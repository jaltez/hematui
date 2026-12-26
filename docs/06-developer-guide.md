# Developer Guide: Build a HemaTUI App in Blood

HemaTUI lets you write one pure Elm-style Blood application (`State` + `Msg` + `draw` + `update`) and deploy it everywhere:
- **Native GPU Desktop** (`apps/hema_host` on macOS Metal, Linux Wayland/X11+wgpu, Windows D3D12)
- **Installable Mobile / Cross-OS PWA** (`apps/hema_host_web` compiled to WebAssembly via `pkg/ui/web`)
- **Any Classic Terminal / SSH / Termux / Moshi / `tmux`** (`packages/hema_fallback` via `pkg/tui` + `pkg/terminal`, with narrow-screen vertical stacking)

---

## 1. Prerequisites

```sh
# Install Blood 0.0.23+ (pinned in workspace.blood)
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh
export PATH="$HOME/.blood/bin:$PATH"

# Linux requires Clang 16+ and lld (for native & wasm-ld builds)
sudo apt install clang lld
```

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

Wire `main()` using `hema.app.serve_proto_stdio` (for Terminal 2.0 / SSH) and `hema.app.run_classic_interactive` (for classic terminals):
- See [apps/hema_demo/main.blood](../apps/hema_demo/main.blood) for the complete working workbench with live OS PTY streaming.

---

## 3. Running & Verifying the Workspace

### Run the full 9-gate verification suite
```sh
./scripts/verify-all.sh
```
This runs:
1. `blood check` across all 11 workspace packages
2. `blood lint` (0 findings gate)
3. `blood test` (unit tests, `verify.property` fuzzing, 3 exhaustive `pkg/verify` finite-state proofs, live OS pipes, live OS PTY, headless `pkg/ui` GPU renders, and `pkg/ui/web` 12-plane WASM surface tests)
4. Native builds (`hema_demo` and `hema_host`)
5. **Live two-process E2E IPC + PTY probe**: `hema_host --exec-probe hema_demo --proto`
6. Headless GPU compositor probe on both `Wide` desktop and `Compact` mobile viewports
7. Dual-pipeline workbench showcase
8. Release WebAssembly build (`wasm32-wasip1 --release`) + gzip size report
9. Native `ui.web` 12-plane surface probe

### Interactive & Remote SSH Modes

```sh
# 1. Run the showcase workbench interactively in any standard terminal
blood run hema.demo.main -- --interactive

# 2. Launch the native GPU Terminal 2.0 host window
blood run hema.host.main

# 3. Connect hema-host to a remote server over standard system SSH (zero unaudited crypto)
blood run hema.host.main -- connect user@server --jump bastion -- /path/to/hema_demo --proto

# 4. Build the Tier-2 Mobile/Cross-OS WebAssembly PWA artifact
blood build hema.host.web.main --target wasm32-wasip1 --release -o hema_host_web.wasm
```

---

## 4. Measured Baseline Benchmarks (Blood `0.0.23`, Linux `x86_64`)

| Metric | Measured Result |
|---|---|
| Full 16-node workbench initial sync (`Channel.Scene`, LZ4 + static UI dict) | **775 bytes** |
| Metric click incremental delta (`Channel.Scene`, LZ4 + dict) | **141 bytes** |
| Spring-animated Command Palette open delta (`Channel.Scene`, LZ4 + dict) | **191 bytes** |
| Mobile `Control.Resume` catch-up delta (`gen 1 → 3`, LZ4 + dict) | **302 bytes** |
| Client-side `pkg/motion` `POP.enter` spring settle time | **17 frames @ 60 fps** (0 network bytes during animation) |
| Live two-process E2E IPC (`hema_host --exec-probe` ↔ `hema_demo --proto` + live `pkg/pty` → `pkg/vt`) | **Pass** (`gen=3`, `nodes=16`, `pty_received=true`, exit `0`) |
| `hema_host_web.wasm` (`--target wasm32-wasip1 --release`, full `hema.proto` + `pkg/lz4` + `pkg/vt` + `pkg/motion` + `pkg/ui/web`) | **1.81 MB raw / 663 KB gzipped** |
| Workspace test suite (`blood test`) | **31 / 31 passed**, **0 lint findings** |
