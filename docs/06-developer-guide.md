# Developer Guide: Build a HemaTUI App in Blood

HemaTUI lets you write one pure Elm-style Blood application (`State` + `Msg` + `draw` + `update`) and deploy it everywhere:
- **Native GPU Desktop** (`apps/hema_host` on macOS Metal, Linux Wayland/X11+wgpu, Windows D3D12)
- **Installable Mobile / Cross-OS PWA** (`apps/hema_host_web` compiled to WebAssembly via `pkg/ui/web`)
- **Any Classic Terminal / SSH / Termux / Moshi / `tmux`** (`packages/hema_fallback` via `pkg/tui` + `pkg/terminal`, with narrow-screen vertical stacking)

---

## 1. Prerequisites

```sh
# Install Blood 0.0.26+ (the version pinned in workspace.blood; `blood` auto-dispatches to it)
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh --version 0.0.26
export PATH="$HOME/.blood/bin:$PATH"

# Linux requires Clang 16+ and a wasm-ld matching your Clang's major version
sudo apt install clang lld

# Dependency provenance receipts: `blood check` (and every other verb) refuses to run without them
blood pkg fetch
```

Toolchain notes (verified on Blood `0.0.26`):
- **Clang 16+** (18 in CI, 20 verified locally; no `BLOOD_CC` wrapper needed). On Blood ≤ 0.0.23, Clang ≥ 19 failed to build `pkg/ui`'s C sources because the compiler passed `-fno-gnu-inline-asm` (upstream [#229](https://github.com/anomalyco/blood/issues/229)); the fix shipped in v0.0.24 and is what this pin includes.
- **The workspace pin drives everything.** `toolchain` in `workspace.blood` selects the installed toolchain (`blood` auto-dispatches), `blood pkg update` re-pins `package.lock` to that release's package tags, and CI installs whatever version is pinned.
- **`wasm-ld` must match your Clang.** A mismatch fails the WASM link with `Opaque pointers are only supported in -opaque-pointers mode`; point `BLOOD_WASM_LD` at the matching linker (e.g. `/usr/lib/llvm-<N>/bin/wasm-ld`).
- **Node ≥ 22** for `scripts/verify-wasm-e2e.mjs` (gate 9): `ui_web_js/abi.js` is a browser ES module without a `package.json`, and Node only auto-detects ESM syntax in `.js` files since v22.7.
- `BLOOD_CC` overrides the C compiler used for FFI sources.
- What else HemaTUI is waiting on upstream: [upstream/README.md](upstream/README.md).

---

## 2. Minimal HemaTUI App (~35 Lines of Blood)

Create a package depending on `hema.kit` and `hema.app`:

```blood
namespace my_monitor

@derive(Copy, Eq, Show)
pub enum Msg { Sample, ToggleHelp, Approve, Reject, Quit }

@derive(Copy, Eq, Show)
pub struct State { pub ticks: u64 = 0, pub show_help: bool = false }

pub fn draw(s: State, mut v: hema.kit.View<Msg>) {
    v.split_h("main", 3500) { mut v =>
        v.panel("left", "Cluster") { mut v =>
            v.text("t", "Samples: ${s.ticks}", .{ bold: true })
            v.button("b1", "Sample (+1)", .Sample, true)
            v.button("b2", "Help", .ToggleHelp)
            v.status_inbox("inbox", "Inbox", ["ok|api healthy", "run|canary 25%"])
        }
        v.col("right", .{ gap: 1 }) { mut v =>
            v.sparkline("lat", "Latency", [12u16, 18u16, 32u16, 15u16], "ms")
            v.diff_view("diff", "deploy.yaml", ["@@ -4,1 +4,1 @@", "-replicas: 2", "+replicas: 4"])
            v.approval_card(
                "appr",
                hema.kit.ApprovalCardSpec {
                    title: "Scale Replicas",
                    command: "kubectl apply -f deploy.yaml",
                    risk_badge: "MED",
                },
                .Approve,
                .Reject,
            )
            v.pty_pane("sh", "Remote Shell", 1)
        }
    }
    if s.show_help {
        v.layer("help", "Shortcuts", 100, .Pop) { mut v =>
            v.text("h1", "Tab/Enter navigate · q quits", .{ dim: true })
        }
    }
}

pub fn update(mut s: State, move msg: Msg) -> hema.app.AppAction {
    match move msg {
        .Sample => { s.ticks += 1; .Redraw }
        .ToggleHelp => { s.show_help = !s.show_help; .Redraw }
        .Approve | .Reject => .Redraw
        .Quit => .Quit
    }
}
```

### Media preview (images pulled on demand)

Register the bytes once and reference them from `draw`; hosts that can render images pull them over `Channel.Assets`, everything else shows `alt_text`:

```blood
let assets = Vec.new<hema.app.RegisteredAsset>()
assets.push(hema.app.RegisteredAsset { id: "shot:1", mime: .Png, data: png_bytes })
// in draw:  v.media_preview("shot", hema.kit.MediaSpec { asset_id: "shot:1", alt_text: "Dashboard", px_w: 320, px_h: 180 })
hema.app.run_auto_with_assets(initial, "Title", pty_cfg, assets, draw, update)?
```

Limits: ids ≤ 128 bytes, one asset ≤ 4 MiB, streamed in ≤ 240 KiB chunks paced by mux credits. `hema-host` decodes PNG/JPEG/WebP/GIF/BMP/QOI with `pkg/image`; `hema-host-web` and classic terminals render the alt text (see roadmap § Open Items). Try it: `blood run hema.demo.main -- --media`.

Wire `main()` using `hema.app.serve_proto_stdio` (for Terminal 2.0 / SSH) and `hema.app.run_classic_interactive` (for classic terminals):
- See [apps/hema_demo/main.blood](../apps/hema_demo/main.blood) for the complete working workbench with live OS PTY streaming.

---

## 3. Running & Verifying the Workspace

### Run the full 11-gate verification suite
```sh
./scripts/verify-all.sh
```
This runs (CI executes exactly the same script on `ubuntu-24.04`):
0. `blood pkg fetch` — verifies dependency provenance receipts for `package.lock` (required on any fresh machine)
1. `blood check` across all 13 workspace packages (8 `packages/` + 5 `apps/`)
2. `blood lint` (0 findings gate)
3. `blood test` — 54 tests: unit tests, `std.Tape` property fuzzing, 3 exhaustive `pkg/verify` finite-state proofs, a 200-trial deterministic discrete-event network simulation (`hema_transport/sim_tests.blood`: 50–250 ms RTT, MTU fragmentation, PTY flood, SSH drop → `Control.Resume`), live OS pipes, live OS PTY, live TCP WebSocket, headless `pkg/ui` GPU renders, and `pkg/ui/web` 12-plane WASM surface tests
4. Native builds (`hema_demo`, `hema_ops`, `hema_host` and `hema_ws_bridge`)
5. **Live two-process E2E IPC + PTY probe**: `hema_host --exec-probe hema_demo --proto`, plus a `hema_ops` console snapshot
6. Headless GPU compositor probe on both `Wide` desktop and `Compact` mobile viewports
7. Dual-pipeline workbench showcase (`hema_demo --snapshot`: prints the wire sizes below)
8. Tier-2 Mobile/Cross-OS PWA build (`wasm32-unknown-unknown --emit cdylib --release` + `pkg/ui/web/js` bundle) with gzip size report
9. **Live V8/Node E2E**: 0-import WASM PWA ↔ RFC 6455 WebSocket bridge ↔ `hema_demo --proto`, including a mobile Wi-Fi→5G reconnect with `Control.Resume` catch-up
10. Native `ui.web` 12-plane surface probe (`blood run hema.host.web.main`)
11. **Live SSH transport E2E**: `hema_host connect <user>@127.0.0.1 --port <P> --identity <key> --no-host-key-check --probe -- hema_demo --proto` against a throwaway sshd started by `scripts/ci-sshd.sh` (ephemeral ed25519 host/client keys in a fresh temp dir; never touches `/etc/ssh` or `~/.ssh`). Skipped automatically on machines without `sshd`

### Interactive & Remote SSH Modes

```sh
# 1. Run the showcase workbench interactively in any standard terminal
blood run hema.demo.main -- --interactive

# 2. Launch the native GPU Terminal 2.0 host window
blood run hema.host.main

# 3. Connect hema-host to a remote server over standard system SSH (zero unaudited crypto)
blood run hema.host.main -- connect user@server --jump bastion -- /path/to/hema_demo --proto

# 4. Build the Tier-2 Mobile/Cross-OS WebAssembly PWA artifact (dist dir defaults to /tmp/hematui-verify/pwa)
scripts/build-pwa.sh

# 5. Serve the PWA with a backend (loopback by default; --bind 0.0.0.0 for LAN phones — unauthenticated)
/tmp/hematui-verify/hema_ws_bridge --port 8787 --pwa-dir /tmp/hematui-verify/pwa --exec /tmp/hematui-verify/hema_demo --proto
/tmp/hematui-verify/hema_ws_bridge --port 8787 --pwa-dir /tmp/hematui-verify/pwa connect user@server -- /path/to/hema_demo --proto
```

See [07-validation-checklist.md](07-validation-checklist.md) for the manual pass on real devices.

---

## 4. Measured Baseline Benchmarks (Blood `0.0.26`, Linux `x86_64`)

| Metric | Measured Result |
|---|---|
| Full 16-node workbench initial sync (`Channel.Scene`, LZ4 + static UI dict) | **632 bytes** |
| Metric click incremental delta (`Channel.Scene`, LZ4 + dict) | **133 bytes** |
| Spring-animated Command Palette open delta (`Channel.Scene`, LZ4 + dict) | **191 bytes** |
| Mobile `Control.Resume` catch-up delta (`gen 1 → 3`, LZ4 + dict) | **294 bytes** |
| Client-side `pkg/motion` `POP.enter` spring settle time | **17 frames @ 60 fps** (0 network bytes during animation) |
| Live two-process E2E IPC (`hema_host --exec-probe` ↔ `hema_demo --proto` + live `pkg/pty` → `pkg/vt`) | **Pass** (`gen=3`, `nodes=16`, `live_pty_echo=true`, `exited_zero=true`) |
| Live V8/Node E2E (`hema_host_web.wasm` ↔ `hema_ws_bridge` ↔ `hema_demo --proto` + reconnect) | **Pass** (`quads=18`, `runs=16`, `controls=8`, `gen=2`, `resume=ok`) |
| `hema_host_web.wasm` (`wasm32-unknown-unknown --emit cdylib --release`, full `hema.proto` + `pkg/lz4` + `pkg/vt` + `pkg/motion` + `pkg/ui/web`) | **1,863,106 B raw / 658,235 B gzipped** (CI, Clang 18; `gzip -c` default level; +48 KB raw versus Blood 0.0.23 from the larger upstream `ui`/`ui.web`) |
| Workspace test suite (`blood test`) | **54 / 54 passed**, **0 lint findings** |

The wire sizes and the spring settle time are byte-for-byte identical on Clang 18 (CI) and Clang 20; the WASM size shifts by a few KB with the Clang version.
