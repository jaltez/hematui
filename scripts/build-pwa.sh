#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.blood/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${1:-/tmp/hematui-verify/pwa}"

mkdir -p "$DIST_DIR/ui_web_js"
cd "$ROOT_DIR"

echo "==> Building zero-import hema_host_web.wasm (wasm32-unknown-unknown cdylib release)"
blood build hema.host.web --target wasm32-unknown-unknown --emit cdylib --release -o "$DIST_DIR/hema_host_web.wasm"

echo "==> Bundling PWA shell & Blood pkg/ui/web/js modules into $DIST_DIR"
cp "$ROOT_DIR"/apps/hema_host_web/pwa/* "$DIST_DIR/"

UI_WEB_JS_DIR="$(find "$HOME/.cache/blood/v1/pkgs" -maxdepth 3 -type d -name js -path '*/js' -exec test -f '{}/window.js' \; -print | head -n 1)"
if [[ -z "$UI_WEB_JS_DIR" ]]; then
  echo "error: could not locate Blood pkg/ui/web/js in ~/.cache/blood/v1/pkgs" >&2
  exit 1
fi
cp "$UI_WEB_JS_DIR"/*.js "$DIST_DIR/ui_web_js/"

RAW_BYTES=$(wc -c < "$DIST_DIR/hema_host_web.wasm")
GZ_BYTES=$(gzip -c "$DIST_DIR/hema_host_web.wasm" | wc -c)
echo "    PWA bundle ready at $DIST_DIR (hema_host_web.wasm: raw=${RAW_BYTES}B, gzip=${GZ_BYTES}B)"
