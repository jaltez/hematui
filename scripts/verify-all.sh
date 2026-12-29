#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.blood/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="/tmp/hematui-verify"
mkdir -p "$OUT_DIR"

cd "$ROOT_DIR"

echo "==> 0. blood pkg fetch (verify dependency provenance receipts for package.lock)"
# Receipts are materialised into the user-level Blood cache (~/.cache/blood) by
# `blood pkg fetch`; `blood check` refuses to run without them, so any fresh machine
# (CI runner, new clone) must fetch first.
blood pkg fetch

echo "==> 1. blood check"
blood check

echo "==> 2. blood lint"
blood lint

echo "==> 3. blood test (unit, property, pkg/verify proofs, OS pipes, OS PTY, TCP WS, GPU & WASM surfaces)"
blood test

echo "==> 4. Native builds (hema_demo, hema_ops, hema_host & hema_ws_bridge)"
blood build hema.demo.main -o "$OUT_DIR/hema_demo"
blood build hema.ops.main -o "$OUT_DIR/hema_ops"
blood build hema.host.main -o "$OUT_DIR/hema_host"
blood build hema.ws.bridge.main -o "$OUT_DIR/hema_ws_bridge"

echo "==> 5. Live two-process E2E HemaProto + Interactive PTY verification (hema_host --exec-probe -> hema_demo --proto)"
"$OUT_DIR/hema_host" --exec-probe "$OUT_DIR/hema_demo" --proto

echo "==> 5b. Live HemaOps Git diff & approval console snapshot"
"$OUT_DIR/hema_ops" | head -n 20

echo "==> 6. Headless GPU compositor probe (Wide desktop + Compact mobile)"
"$OUT_DIR/hema_host" --headless

echo "==> 7. Dual-pipeline workbench showcase"
"$OUT_DIR/hema_demo"

echo "==> 8. Tier-2 Mobile/Cross-OS PWA build (0-import wasm32 cdylib + pkg/ui/web/js bundle)"
"$ROOT_DIR/scripts/build-pwa.sh" "$OUT_DIR/pwa"

echo "==> 9. Live V8/Node E2E: 0-import WASM PWA <-> RFC 6455 WebSocket bridge <-> hema_demo --proto (+ mobile reconnect)"
timeout 30 node "$ROOT_DIR/scripts/verify-wasm-e2e.mjs" "$OUT_DIR/pwa" "$OUT_DIR/hema_ws_bridge" "$OUT_DIR/hema_demo"

echo "==> 10. Native ui.web 12-plane surface probe"
blood run hema.host.web.main

echo "==> 11. Live SSH transport E2E (hema_host connect --probe over a throwaway sshd)"
# Optional gate: machines without sshd (or where the throwaway sshd cannot
# start) skip it — the suite must still pass there. Everything is ephemeral:
# scripts/ci-sshd.sh generates throwaway ed25519 keys in its own temp dir and
# never touches /etc/ssh or ~/.ssh.
SSH_USER="${USER:-$(id -un)}"
if sshd_out="$(bash "$ROOT_DIR/scripts/ci-sshd.sh")"; then
    eval "$sshd_out"
    gate11_ok=0
    if "$OUT_DIR/hema_host" connect "${SSH_USER}@127.0.0.1" --port "$HEMA_SSH_PORT" --identity "$HEMA_SSH_KEY" --no-host-key-check --probe -- "$OUT_DIR/hema_demo" --proto; then
        gate11_ok=1
    fi
    sshd_pid="$(cat "$HEMA_SSH_PIDFILE" 2>/dev/null || true)"
    if [ -n "$sshd_pid" ] && kill "$sshd_pid" 2>/dev/null; then
        wait "$sshd_pid" 2>/dev/null || true
    fi
    if [ "$gate11_ok" != 1 ]; then
        echo "gate 11 failed: hema_host SSH connect probe exited non-zero (sshd log: $(dirname "$HEMA_SSH_PIDFILE")/sshd.log)" >&2
        exit 1
    fi
    rm -rf "$(dirname "$HEMA_SSH_PIDFILE")"
else
    echo "    skipped (no sshd available)"
fi

echo "==> ALL 11 VERIFICATION GATES PASSED"
