# HemaTUI

**A Blood-native Terminal 2.0 core, kernel, UI kit, and cross-OS host ecosystem for building rich, resumable terminal apps over SSH with native GPU UX and automatic classic-terminal fallback.**

HemaTUI lets developers write a single Elm-style application in [Blood](https://blood-lang.org) and run it everywhere—locally, over standard `ssh`, on a 6-inch mobile PWA over flaky Wi-Fi/5G, or inside any classic terminal (Kitty, Ghostty, Windows Terminal, Termux, Moshi, `tmux`)—with GPU-accelerated compositing, 60–120 fps client-side spring motion, native layering, live embedded VT500/PTY panes, and formal protocol verification.

---

## Architecture at a Glance

```mermaid
flowchart TD
    subgraph AppSide["Application Process (Local or Remote over SSH)"]
        App["User App (Blood)"] --> Kit["hema.kit\nSemantic View/Msg SDK"]
        Kit --> AppRt["hema.app + hema.kernel\nSessionServer (Scene-Graph SSP), Diff, Router"]
        AppRt --> ProtoA["hema.proto\n13 Primitives, Control.Resume, LZ4+Dict"]
        AppRt --> PtySrv["hema.pty\nReal OS PTY (POSIX / ConPTY)"]
        AppRt --> Fallback["hema.fallback\nNarrow-aware pkg/tui + Kitty U+10EEEE + Sixel"]
    end

    ProtoA <-->|"Multiplexed Binary over System ssh -T stdio"| HostCore
    PtySrv <-->|"Channel.Pty"| HostCore

    subgraph ClientSide["Local Client (Desktop Native GPU + Mobile/Cross-OS WASM PWA)"]
        HostCore["hema.host.core\nRetained Scene, pkg/motion Springs, pkg/vt Emulator"]
        NativeHost["apps/hema_host\npkg/ui (Metal / Vulkan / D3D12) + Wide/Compact Responsive"]
        WebHost["apps/hema_host_web\npkg/ui/web WASM + Installable PWA Shell"]
        HostCore --> NativeHost
        HostCore --> WebHost
    end
```

---

## Workspace Packages (13 Blood Members)

| Package | Namespace | Caps / FFI | Role |
|---|---|---|---|
| `packages/hema_proto` | `hema.proto` | `caps: []` (Pure) | 13 semantic primitives (incl. `Media` asset props), `ScenePatch`, `InputEvent` (incl. `TextChanged`, `SplitDragged`), `ControlMsg` (`Resume`, `ViewportProfile`, `AssetRequest`), content-addressed `Channel.Assets` chunks (≤ 240 KiB each, ≤ 4 MiB per asset), 8-byte mux framing with LZ4 + static UI dictionary (`FLAG_DICT_LZ4`), handshake & credit-mux state machines + `pkg/verify` proofs |
| `packages/hema_kernel` | `hema.kernel` | `caps: []` (Pure) | Retained `SceneTree`, structural differ (`apply(a, diff(a, b)) == b`), capability router, resumable multi-client `SessionServer` (non-resizing mobile peeks) + `pkg/verify` proof |
| `packages/hema_kit` | `hema.kit` | `caps: []` (Pure) | Elm-style `View<Msg>` builders: `split_h`, `panel`, `layer`, `button`, `sparkline`, `diff_view`, `approval_card`, `status_inbox`, `pty_pane`, `input`, `media_preview`, `vlist` + `VListWindow`, and `pkg/fuzzy` `command_palette` |
| `packages/hema_host_core` | `hema.host.core` | `caps: []` (Pure) | Client scene sync, `pkg/motion` 60–120 fps spring tracks, `ViewportProfile` + drawer state, and pure-Blood `pkg/vt` VT500/xterm emulation with styled ANSI/RGB rows + cursor |
| `packages/hema_transport` | `hema.transport` | `[.Stdio, .Process, .Clock]` | In-band APC/`DA1` probe parser, fragmented `FrameStream` accumulator, and OS `ssh -T -e none` / local child-process pipe driver (zero unaudited crypto) |
| `packages/hema_pty` | `hema.pty` | `[.Env, .Process]`, `pty` FFI | Bridges real OS pseudo-terminals (`pkg/pty`: POSIX PTY / Windows ConPTY) to `Channel.Pty` frames |
| `packages/hema_fallback` | `hema.fallback` | `[.Env, .Stdio, .Tty]`, `tui` | Narrow-screen-aware `pkg/tui` fallback (sub-cell braille charts on wide terminals, block sparklines on narrow ones, colored diffs, approval cards, status inbox, `Media` alt-text placeholders), interactive `tui.run` runner, plus Kitty (`U+10EEEE`) & Sixel encoders (runtime tier dispatch pending) |
| `packages/hema_app` | `hema.app` | App runtime | Reusable generic `AppServer<S, Msg>` with an asset registry (`register_asset` → `AssetRequest` answered with credit-paced `Channel.Assets` chunks), pure scheduling core `ProtoRuntime` behind a thin OS shell (`serve_proto_with_live_pty`), zero-flag `run_auto` negotiation, and `run_classic_interactive` |
| `apps/hema_host` | `hema.host` | Native GPU (`pkg/ui`, `pkg/image`) | Live `PoolTasks` + `ui.app.Runner` GPU Terminal 2.0 compositor (`Wide` desktop + `Compact` mobile drawer) that pulls `Media` assets on demand, decodes them with `pkg/image` and uploads them as GPU images, `--exec`, `connect <user@host> -- <cmd>`, `--headless`, `--exec-probe` |
| `apps/hema_host_web` | `hema.host.web` | 0-import WASM (`pkg/ui/web`) | Tier-2 cross-OS & mobile WebAssembly host (**1.81 MB raw / 649 KB gzipped** in CI, 0 imports, 22 `@export` ABI symbols) + live canvas/PTY PWA (`apps/hema_host_web/pwa/`) |
| `apps/hema_ws_bridge` | `hema.ws.bridge` | `[.Net, .Fs, .Process, ...]` | Zero-TLS pure-Blood RFC 6455 WebSocket-to-SSH/local bridge + static PWA server keeping remote sessions alive across mobile Wi-Fi↔5G reconnects |
| `apps/hema_demo` | `hema.demo` | Workbench app | Agent & Ops Workbench showcasing live sparklines, diffs, approval cards, status inbox, animated command palette, continuous live PTY, `--auto`, `--interactive`, and `--proto` |
| `apps/hema_ops` | `hema.ops` | Dogfood Git/Ops app | Live Git status & diff inspector with `pkg/fuzzy` Command Palette, `VListWindow`, approval card, and embedded repo shell (`--auto`, `--interactive`, `--proto`) |

---

## Quickstart & Verification

Prerequisites: Blood `0.0.23` (pinned in `workspace.blood`), Clang **16–18** with a matching `wasm-ld` (Clang ≥ 19 breaks Blood 0.0.23's `pkg/ui` C sources — upstream [#229](https://github.com/anomalyco/blood/issues/229), fixed in v0.0.24; see the [developer guide](docs/06-developer-guide.md#1-prerequisites)), and Node ≥ 22 for the WASM E2E gate.

```sh
export PATH="$HOME/.blood/bin:$PATH"

# One-time per machine: dependency provenance receipts (required before any blood verb)
blood pkg fetch

# Run all 11 verification gates (check, lint, 53 tests incl. 3 formal proofs and a 200-trial
# deterministic network simulation, native builds,
# live two-process E2E IPC + PTY probe, headless GPU probe, WASM build + live Node/V8 E2E,
# ui.web surface probe, real-ssh transport probe)
./scripts/verify-all.sh

# Run the workbench interactively in your current terminal
blood run hema.demo.main -- --interactive

# MediaPreview showcase: a PNG pulled over Channel.Assets (hema-host renders it on the GPU)
blood run hema.demo.main -- --media

# Launch native GPU host (or connect over SSH)
blood run hema.host.main
blood run hema.host.main -- connect user@host --jump bastion -- hema_demo --proto
```

### Verified Highlights (Blood `0.0.23`, CI on `ubuntu-24.04` / Clang 18)
- **Wire efficiency**: `632B` initial 16-node workbench, `133B` metric delta, `191B` animated Command Palette delta, `294B` mobile `Control.Resume` catch-up delta (LZ4 + static UI dict, trained on real `ScenePatch` traces) — printed by `hema_demo --snapshot` (gate 7).
- **Zero-jitter motion**: `pkg/motion` springs settle on client in `17` frames @ 60 fps with `0` animation bytes over SSH.
- **Compact WASM**: `hema_host_web.wasm` builds via `wasm-ld` to **`1,814,224 B` raw / `649,410 B` gzipped** (including `hema.proto`, `pkg/lz4`, `pkg/vt`, `pkg/motion`, and `pkg/ui/web`); the exact size shifts by a few KB with the Clang version.
- **Quality gate**: `blood check` green, `0` `blood lint` findings, `53/53` tests passing (including 3 exhaustive `pkg/verify` finite-state model-checking proofs and a 200-trial deterministic network simulation: 50–250 ms RTT, MTU fragmentation, PTY flood and an SSH drop recovered by `Control.Resume`), live two-process E2E (`gen=3`, `nodes=16`, `live_pty_echo=true`) and the V8/Node WASM ↔ WebSocket ↔ `hema_demo --proto` E2E with mobile reconnect (`resume=ok`).
- **CI**: [green on `main`](https://github.com/jaltez/hematui/actions) since 2026-12-29 (the initial commit's only run failed at gate 1 for missing provenance receipts).

---

## Documentation Index

| Document | Purpose |
|---|---|
| [00-seed-investigation.md](docs/00-seed-investigation.md) | Distilled research on terminal graphics protocols, SSH & `tmux` constraints, retained-mode Terminal 2.0 design, and Blood vs. Rust tradeoffs |
| [01-architecture.md](docs/01-architecture.md) | All-Blood layered architecture, Blood package mapping, verification strategy, and guardrails |
| [02-protocol-spec.md](docs/02-protocol-spec.md) | `HemaProto v0.1` wire specification: handshake, 8-byte mux framing, LZ4 dictionary deltas, closed primitives, `Control.Resume`, and fallback matrix |
| [03-roadmap.md](docs/03-roadmap.md) | Phased engineering roadmap (Phases 0–5) with milestones and verification gates, plus a per-phase **status** and the precise list of open items |
| [04-initial-scaffold-plan.md](docs/04-initial-scaffold-plan.md) | Initial scaffold plan & milestone status checklist (complete; kept as historical record) |
| [05-mobile-and-resumability.md](docs/05-mobile-and-resumability.md) | Mobile SSH compatibility (Termux, Moshi, Herdr), Scene-Graph SSP resumption, responsive multi-client viewports, and 3-tier mobile rollout |
| [06-developer-guide.md](docs/06-developer-guide.md) | Hands-on guide to building and running HemaTUI apps in Blood + measured benchmarks |
| [07-validation-checklist.md](docs/07-validation-checklist.md) | Manual pass on real devices: GPU window, PWA on a phone, classic terminals, remote SSH bandwidth |
