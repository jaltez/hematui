# HemaTUI Roadmap

This roadmap takes HemaTUI from an empty repository to a verified, high-efficiency, all-Blood Terminal 2.0 core, kernel, kit, and cross-OS host ecosystem.

---

## Milestone Overview

```mermaid
flowchart LR
    P0["Phase 0\nToolchain & Workspace"] --> P1["Phase 1\nhema-proto + Proofs"]
    P1 --> P2["Phase 2\nhema-kernel + hema-kit\n+ Classic Fallback"]
    P2 --> P3["Phase 3\nhema-host Native GPU\n+ Local Loopback"]
    P3 --> P4["Phase 4\nSSH Transport, PTY Panes\n& Motion/Layering"]
    P4 --> P5["Phase 5\nhema-host-web (WASM),\nKitty/Sixel & Perf"]
```

---

## Status (as of 2026-12-29)

Everything in Phases 0–5 that CI can exercise is implemented and green (`./scripts/verify-all.sh`, 11 gates, 54 tests). What remains is listed per phase below and spelled out under *Open Items*.

| Phase | State | Evidence / notes |
|---|---|---|
| 0 | ✅ Done | `toolchain: "0.0.26"` pinned in `workspace.blood` (migrated from 0.0.23 on 2026-12-29; CI installs the pinned version); CI green on `main` since `3dc8cd0` (the initial commit's run failed at gate 1 on missing dependency receipts). |
| 1 | ✅ Done | 3 exhaustive `pkg/verify` proofs (handshake, mux credit/priority, resumable session) + `std.Tape` property tests; `hema.proto` is `caps: []` with zero FFI. |
| 2 | ✅ Done | Interactive `tui.run` runner (`hema_fallback/runner.blood`), narrow-screen stacking, Kitty `U+10EEEE` + Sixel encoders (`hema_fallback/pixel_proto.blood`). |
| 3 | ✅ Done | `apps/hema_host` (`--exec`, `--headless` Wide/Compact); live two-process loopback E2E is gate 5. |
| 4 | ✅ Done (bandwidth measurement manual) | SSH driver (exercised in CI through a throwaway sshd, gate 11), `Channel.Pty`, `pkg/vt` panes, primary-controller `WinSize` gating, and the runtime core extracted behind an I/O seam with two deterministic property tests (wire-level and loop-level). Remaining manual step: the < 10 KB/s bandwidth measurement against a real remote server. |
| 5 | 🟡 Mostly done | WASM PWA, WebSocket↔SSH bridge, `Control.Resume`, independent multi-client viewports, `DiffView`/`ApprovalCard`/`StatusInbox`, `MediaPreview` v0.1 (pull-based `Channel.Assets`, decoded on the native host with `pkg/image`), LZ4 dictionary trained on real traces, developer guide. **Open:** Kitty/Sixel runtime dispatch (blocked upstream), `MediaPreview` on web/fallback, Phase 6 evaluation. |
| 6 | ⬜ Not started | By design (post-v1). |

### Open Items

1. **Deterministic coverage of the live runtime (Phase 4) — done via an I/O seam.** The scheduling core of `hema.app.serve_proto_with_live_pty` now lives in the pure `hema.app.ProtoRuntime` (`proto_runtime.blood`: `AppServer` + credit/priority mux + Pty/Assets backlogs; `ingest` / `push_pty` / `drain`), and the OS shell only moves bytes between stdin/stdout, the PTY bridge and that core. Two deterministic property tests drive production code: `hema_transport/sim_tests.blood` (wire-level: RTT, fragmentation, PTY flood, SSH drop → `Control.Resume`) and `hema_app/runtime_tests.blood` (loop-level: credit pacing bounds, Control/Scene never queued, keystroke routing, primary-only shell resize, media chunks in order). `std.tasks.Tasks.Deterministic` + `std.sim.ClockCtrl` are therefore not needed for determinism; the remaining untested surface is the byte plumbing itself (reader fork, `bridge.read_frame`, `Stdio.write_out`), which gates 5 and 11 exercise end-to-end.
2. **Kitty/Sixel runtime dispatch (Phase 5) — blocked upstream.** The encoders and the tier selector exist and are unit-tested (`hema_fallback/pixel_proto.blood`: `encode_kitty_rgb_upload`, `encode_kitty_placeholder_grid`, `encode_sixel_sparkline`, `render_sparkline_for_tier`), and `hema.transport.parse_probe_reply` recognises Kitty/Sixel `DA1` replies, but `hema_fallback.render_scene` has no way to place pixel output: in `pkg/tui` 0.0.23–0.0.26 the event loop's building blocks are private (`tui.run` delegates to a private `run_with_host`; `dispatch_events`, `open_host`, `drain_rx_batch` are file-private; `Runtime.modes`/`keys`/`rx` are private fields), there is no post-flush raw-write hook, and neither `draw` nor `on_event` ever sees the layout (`Runtime.node_rect` is only reachable outside `tui.run`). A faithful custom runner would mean forking that loop. **Needed upstream:** a hook such as `tui.run_with_after_flush(rt, …, after_flush: |mut terminal.Host, mut Runtime<Msg>| -> ())` so the fallback can emit the Kitty `a=T` upload once and `a=t,i=<id>` placements (or Sixel) at `node_rect(canvas_id)` after each frame. Until then, `Canvas` renders as a sub-cell braille chart (2 samples per cell, 8 levels) on terminals ≥ 60 columns and as an 8-level block sparkline on narrower ones. **To validate once unblocked:** Kitty ≥ 0.20, Ghostty, WezTerm, Konsole, Windows Terminal ≥ 1.22 (Sixel), and inside `tmux` (`U+10EEEE` placeholders). The request is drafted in [upstream/pkg-tui-after-flush-hook.md](upstream/pkg-tui-after-flush-hook.md).
3. **`MediaPreview` beyond the native host (Phase 5).** v0.1 landed (protocol v2): `hema.kit.media_preview` + `hema.app.register_asset`, hosts pull bytes with `Control.AssetRequest`, the app answers with credit-paced `Channel.Assets` chunks (`assets.blood`), `hema.host.core` reassembles them, and `hema-host` decodes with `pkg/image` and uploads a GPU image (`sync_images`). Still open: rendering on `hema-host-web` (blocked upstream — `pkg/ui/web` has no texture upload yet, so it shows `alt_text`), pixel rendering in classic terminals (depends on item 2), zoom/pan state in `hema.host.core`, moving decode off the UI thread, and SVG via `pkg/svg`.
4. **v1 dictionary training (Phase 5) — ✅ done: trained on 159 real `ScenePatch` trace patches.** `collect_trace_patches` + `train_dictionary` (`apps/hema_demo/dict_traces.blood`, seeded with the original hand-written tokens) built a 2,047 B `HEMA_LZ4_DICT`; over the trace corpus total wire bytes dropped 51,835 B → 42,130 B (−18.7 %), and the four reference sizes improved to 632 B / 133 B / 191 B / 294 B. Re-run anytime with `blood run hema.demo.main -- --train-dict`; regression-guarded by `apps/hema_demo/dict_tests.blood` (retraining reproduces the baked dictionary exactly).
5. **Phase 4 exit gate on real SSH (bandwidth measurement manual).** The ssh driver is now exercised in CI against a throwaway sshd (gate 11: `scripts/ci-sshd.sh` boots an ephemeral sshd on 127.0.0.1 and `hema_host connect --probe` drives `hema_demo --proto` through the real system `ssh` transport). What remains manual: running `hema_host connect <user@host> -- hema_demo --proto` against a real remote Linux server with an interactive embedded shell and measuring the < 10 KB/s idle/interaction bandwidth.
6. **Phase 6 evaluation.** Native iOS/Android shells, sandboxed WASM micro-modules, Python/Rust remote SDKs.

### Toolchain Notes

- Blood `0.0.26` is pinned; Clang 16+ works (the `-fno-gnu-inline-asm` breakage of ≤ 0.0.23, upstream [#229](https://github.com/anomalyco/blood/issues/229), is fixed since v0.0.24). Upstream moves fast — see [upstream/README.md](upstream/README.md) before the next bump. Node ≥ 22 is required by the WASM E2E gate. Details in [06-developer-guide.md](06-developer-guide.md#1-prerequisites).

---

## Phase 0 — Toolchain, Workspace & Guardrails
**Goal:** Establish a reproducible Blood development environment and clean multi-package workspace structure.

- Install Blood toolchain (`~/.blood/bin`) and pin the compiler version in the repository.
- Verify `blood check`, `blood test`, and `blood run` on Linux x86-64 (and document macOS Apple Silicon + WASM `wasm-ld` prerequisites).
- Initialize `workspace.blood` and skeleton `package.blood` manifests with strict capability boundaries (`caps: []` on pure packages; zero `std.crypto`/`pkg/tls` dependencies).
- Configure CI / local verification script running `blood check`, `blood test`, and capability audits.

**Exit Gate:** `blood check` and `blood test` succeed across the empty workspace in < 1 second.

---

## Phase 1 — `hema-proto` & Formally Verified Wire Core
**Goal:** Build and verify the pure-Blood retained scene IR, binary codec, multiplexer, and handshake state machine.

- Define v0.1 scene types (`NodeId`, `StyleId`, 10 core node kinds, `ScenePatch`, `InputEvent`, `MotionSpec`).
- Implement zero-`unsafe` binary encoder/decoder with strict size/depth limits and `pkg/lz4` block/dictionary compression.
- Implement the 5-channel multiplexer (`Control`, `Scene`, `Input`, `Pty`, `Assets`) with credit-based flow control for `Pty`/`Assets`.
- Implement the in-band TTY handshake state machine (`RawTty → Probing → HemaActive | FallbackActive → Closing`).
- Write **`pkg/verify` finite-state models** proving:
  - Handshake never leaks binary garbage into standard terminals.
  - Multiplexer cannot deadlock or starve `Control`/`Input` under saturated `Pty`.
  - Round-trip codec & patch application preserve scene integrity.
- Add `std.Tape` property-based fuzz tests with shrinking for all wire decoders.

**Exit Gate:** All `pkg/verify` exhaustive proofs and property tests pass with zero failures; `hema-proto` compiles with `caps: []` and zero FFI.

---

## Phase 2 — `hema-kernel`, `hema-kit` & Classic Fallback (`pkg/tui`)
**Goal:** Let Blood apps declare rich interfaces once using `hema-kit` and immediately run them cleanly inside *any* standard terminal.

- Implement `hema-kernel`:
  - Slab-reused retained scene builder and structural tree differ (`old_tree` vs `new_tree` → minimal `ScenePatch`).
  - Focus manager, keybinding router, and semantic `Msg` dispatch.
  - Capability router (`HemaProto` vs `Fallback`).
- Implement `hema-kit` v0.1:
  - Ergonomic Elm-style `hema.View<Msg>` + `hema.Cmds<Msg>` API aligned with Blood's `pkg/ui` & `pkg/tui`.
  - Core components: `Box` (row/col/stack), `Split`, `Panel`, `Text`, `Button`, `Input`, `VList`, `Layer` (modal/palette), `Canvas` (vector sparklines/bars), and `pkg/ui/tokens` dark/light themes.
- Implement `hema-fallback` Tier 3 (`pkg/tui` + `pkg/terminal` + `subcell.blood` for `Canvas`).
- Build `apps/hema_demo` (dashboard with sidebar list, split pane, animated command palette, live chart) running in standard terminals on Linux/macOS/Windows Console.

**Exit Gate:** `apps/hema_demo` runs smoothly in standard terminals with zero flicker, responsive keyboard/mouse input, and full headless `tui.Harness` test coverage.

---

## Phase 3 — `hema-host` (Native GPU Client) & Local Loopback
**Goal:** Bring Terminal 2.0 to life: run the *unmodified* `apps/hema_demo` inside a GPU-accelerated `hema-host` window with app-grade typography, layering, and 60–120 fps spring motion.

- Implement `hema-host-core` (`caps: []`):
  - Patch applier & retained scene store.
  - Local `pkg/motion` spring/ease animation clock with `retarget_at` interruption support.
  - Local smooth scrolling, hover state, split dragging, and `z-index` layer stack (scrim, focus trap, floating drag).
- Implement `apps/hema_host` on `pkg/ui` + `pkg/motion`:
  - Map all 10 `HemaProto` node kinds onto `pkg/ui` (`View`, `canvas.blood`, `layers.blood`, native text/IME).
  - Connect `apps/hema_host` ↔ `apps/hema_demo` over a local child-process `stdio` pipe (exact same framing as SSH).
- Verify 0 ms local interaction latency (resize, hover, scroll, spring open/close of command palette) and dual-backend snapshot parity.

**Exit Gate:** The exact same `apps/hema_demo` binary renders as a crisp TUI in GNOME Terminal/Terminal.app and automatically upgrades into a 60–120 fps GPU-composited app with spring animations and proportional fonts inside `hema-host`.

---

## Phase 4 — Transparent SSH Transport & Embedded VT/PTY Panes
**Goal:** Deliver the complete remote-first Terminal 2.0 experience over standard SSH with classic shells embedded seamlessly inside rich layouts.

- Implement `hema-transport` SSH driver:
  - `hematui connect <user@host> [-- <remote-cmd>]` spawning the system `ssh` binary with clean argv passing (inheriting `~/.ssh/config`, keys, agent forwarding, `ProxyJump`).
  - Handle window resize, signals, reconnect detection, and clean TTY teardown.
- Integrate embedded `PtyPane`:
  - Server-side `pkg/pty` spawning shells (`bash`, `zsh`, `vim`, `htop`) multiplexed over `Channel.Pty` with credit-based flow control.
  - Client-side `pkg/ui/terminal` + `pkg/vt` rendering live VT500/xterm panes inside any `hema-host` split, tab, or floating window.
- Write `std.tasks.Tasks.Deterministic` network simulation tests (50–250 ms RTT, packet fragmentation, sudden SSH drop, noisy PTY flood alongside interactive UI clicks).

**Exit Gate:** Run `apps/hema_demo` on a remote Linux server over real `ssh` with an interactive embedded shell pane, smooth 60–120 fps client animations, and < 10 KB/s idle/interaction bandwidth.

---

## Phase 5 — Cross-OS Reach (`hema-host-web`), Rich Fallbacks & Polish
**Goal:** Maximize cross-OS compatibility (including Windows on day one), upgrade classic terminal fallback to pixel protocols, and harden performance.

- Build `apps/hema_host_web` using `pkg/ui/web` (WASM) as an installable desktop/mobile **PWA** + tiny WebSocket-to-SSH bridge (Tier 2 mobile & zero-install Windows reach), with touch-responsive `Compact` layouts (drawers, bottom sheets, ≥ 44 pt hit targets).
- Add `Control.Resume` session resumption (catch-up delta sync across Wi-Fi↔5G / SSH reconnects) and independent multi-client viewports (non-resizing mobile peeks alongside desktop sessions).
- Standardize high-value technical surfaces in `hema-kit` (`DiffView`, `ApprovalCard`, `StatusInbox`, `MediaPreview`) so remote CLIs/agents render natively across desktop and mobile without brittle hooks.
- Upgrade `hema-fallback` with Tier 1 & Tier 2 pixel renderers for `Canvas` / `Media`:
  - **Kitty Graphics Protocol** with `U+10EEEE` Unicode Placeholders (`tmux`-safe) and cached image IDs.
  - **Sixel** encoder for Windows Terminal ≥ 1.22.
- Train and embed the v1 static LZ4 dictionary on real `ScenePatch` traces and benchmark wire bandwidth, frame times, and memory footprint.
- Publish developer onboarding docs ("Build Your First HemaTUI App in 50 Lines of Blood") and evaluate Phase 6 targets: native mobile shells (`pkg/ui/ios` + `pkg/ui/android` with biometric SSH keys & push notifications), sandboxed WASM micro-modules for 0 ms local filtering, and language-agnostic Python/Rust remote SDKs.

**Exit Gate:** Full cross-OS matrix verified (Linux native, macOS Metal, Windows via Web/ConPTY/D3D12, plus Kitty/Windows Terminal/`tmux` fallbacks) with documented benchmarks.
