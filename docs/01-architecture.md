# HemaTUI Architecture (All-Blood Core, Kernel, Kit & Host)

HemaTUI is designed as a **layered Blood workspace** that bridges Blood's two existing UI worlds—native GPU apps (`pkg/ui` / `pkg/ui/web`) and cell-grid terminal apps (`pkg/tui` / `pkg/terminal`)—through a single retained-mode scene graph, a verified multiplexed SSH wire protocol, and one ergonomic application SDK.

---

## 1. High-Level System Topology

```mermaid
flowchart TD
    subgraph AppSide["Application Binary (Remote or Local)"]
        UserApp["App Code\n(draw + on)"]
        Kit["hema-kit\nDesign tokens, widgets, layouts, motion helpers"]
        Kernel["hema-kernel\nRetained tree, reconciler/differ, focus/routing, capability router"]
        ProtoA["hema-proto\nScene IR, binary framing, LZ4 delta codec, mux"]
        TransportA["hema-transport\nIn-band TTY handshake, stdio mux"]
        Fallback["hema-fallback\nKitty + U+10EEEE / Sixel / pkg/tui + pkg/terminal"]

        UserApp --> Kit --> Kernel
        Kernel --> ProtoA --> TransportA
        Kernel --> Fallback
    end

    TransportA <-->|"System ssh stdio\n(OpenSSH encrypted)"| TransportB

    subgraph ClientSide["HemaTUI Client (Local Machine)"]
        TransportB["hema-transport\nSSH subprocess driver + demux"]
        ProtoB["hema-proto\nDelta apply, asset cache, scene store"]
        HostCore["hema-host-core\nWindow/tile manager, local motion clock, hit-testing"]
        NativeHost["hema-host\npkg/ui (Metal/Vulkan/D3D12) + pkg/motion + pkg/ui/terminal"]
        WebHost["hema-host-web\npkg/ui/web (WASM + Browser Canvas/DOM Bridge)"]

        TransportB --> ProtoB --> HostCore
        HostCore --> NativeHost
        HostCore --> WebHost
    end
```

---

## 2. Package Breakdown & Capability Boundaries

Blood enforces explicit capabilities (`caps: [...]`) and FFI grants (`allow_ffi: true`) in `package.blood` / `workspace.blood`. HemaTUI uses this to keep the core completely pure, deterministic, and portable to both native and `wasm32`:

| Package | Namespace | Capabilities (`caps`) | FFI | Responsibility | Built On (Blood `pkg/*`) |
|---|---|---|---|---|---|
| `packages/hema_proto` | `hema.proto` | `[]` (Pure) | No | Retained scene IR, closed node catalog, declarative motion ops, binary frame codec, channel mux state machine, LZ4 dictionary delta codec, capability handshake messages | `std`, `pkg/lz4` |
| `packages/hema_kernel` | `hema.kernel` | `[]` (Pure core) | No | Retained tree store, structural differ (old tree → minimal `ScenePatch`), focus/keybinding router, virtual-list windowing, local-vs-remote state coordination, backend capability negotiation & fallback selection | `hema.proto`, `pkg/motion`, `pkg/ui/tokens`, `pkg/fuzzy` |
| `packages/hema_kit` | `hema.kit` | `[]` (Pure) | No | Ergonomic app SDK (`hema.View<Msg>`, `hema.Cmds<Msg>`), semantic components (panels, split/tab/floating windows, tables, lists, command palette, inputs, badges, canvas charts, embedded PTY slots), theme tokens & spring presets | `hema.kernel`, `hema.proto`, `pkg/motion`, `pkg/ui/tokens`, `pkg/ui/doc` |
| `packages/hema_transport` | `hema.transport` | `[.Stdio, .Process, .Clock]` | Minimal (via `std`/OS `ssh`) | In-band TTY capability probe & mode switch, framed stdio reader/writer, `ssh` subprocess launcher (`hematui connect`), PTY passthrough bridge, backpressure & keepalive | `hema.proto`, `pkg/pty`, `pkg/terminal` |
| `packages/hema_fallback` | `hema.fallback` | `[.Env, .Stdio]` | Via `pkg/terminal` | Automatic degradation renderer translating `hema.kernel` retained trees into `pkg/tui` + `pkg/terminal` cells, sub-cell Unicode (`subcell.blood`), Sixel bitmaps, or Kitty Graphics (`U+10EEEE` placeholders for `tmux`) | `hema.kernel`, `pkg/tui`, `pkg/terminal`, `pkg/ansi`, `pkg/image`, `pkg/bitmap` |
| `packages/hema_host_core` | `hema.host.core` | `[]` (Pure) | No | Client-side scene store, patch applier, client `pkg/motion` interpolation clock (springs/easings at display refresh), local scroll/pan/zoom/hover state, window/split/tab/modal compositor, asset cache | `hema.proto`, `pkg/motion`, `pkg/ui/tokens`, `pkg/vt` |
| `apps/hema_host` | `hema.host` | Host UI + Process | Yes (via `pkg/ui`, `pkg/pty`) | Native GPU Terminal 2.0 client (macOS Metal, Linux Vulkan, Windows D3D12 as available). Renders `hema.host.core` into `pkg/ui` views and embeds classic shells via `pkg/ui/terminal` | `hema.host.core`, `hema.transport`, `pkg/ui`, `pkg/ui/terminal`, `pkg/motion`, `pkg/svg`, `pkg/image` |
| `apps/hema_host_web` | `hema.host.web` | `[]` (WASM) | No | Browser/PWA Terminal 2.0 client over WebSocket-to-SSH local bridge or remote relay. Provides immediate full-fidelity UX on Windows and locked-down machines | `hema.host.core`, `pkg/ui`, `pkg/ui/web`, `pkg/motion` |
| `apps/hema_demo` | `hema.demo` | App runtime | Via `hema.transport`/`hema.fallback` | Reference showcase app (split panes, animated command palette, virtualized log/table, live vector chart, embedded shell pane) verifying both Terminal 2.0 and classic fallback modes | `hema.kit`, `hema.kernel`, `hema.transport`, `hema.fallback` |

---

## 3. Unified Application Programming Model (`hema-kit`)

HemaTUI adopts the exact **Elm-style functional core** already idiomatic to Blood's `pkg/ui` and `pkg/tui`—so Blood developers feel immediately at home and app logic remains 100% pure and testable:

```blood
namespace my_app

@derive(Copy, Eq)
enum Msg {
    SelectRow(u64),
    TogglePalette,
    FilterChanged(String),
    Quit,
}

struct State {
    selected: u64 = 0,
    palette_open: bool = false,
    filter: String = "",
}

fn draw(s: State, mut v: hema.View<Msg>) {
    v.split_h("workspace", hema.Split { ratio: 0.28 }) { mut left, mut right =>
        left.panel("sidebar", hema.Panel { title: "Services", elevation: .Low }) { mut v =>
            v.vlist("svc_list", count, row_height: 28.0) { mut v, idx =>
                v.row_item(idx, label(idx), selected: s.selected == idx, on_select: .SelectRow(idx))
            }
        }
        right.col("main", hema.Box { gap: 8.0 }) { mut v =>
            v.canvas("metrics", hema.Canvas { height: 180.0 }, draw_sparkline)
            v.pty_pane("shell", shell_channel_id)
        }
    }

    if s.palette_open {
        v.layer("palette", hema.Layer { z: 100, backdrop_blur: 8.0, enter: motion.POP.enter }) { mut v =>
            hema.kit.command_palette(mut v, s.filter, .FilterChanged, .TogglePalette)
        }
    }
}
```

### What Happens Automatically Under the Hood
1. `draw` populates a flat, slab-allocated retained scene description (reusing buffers across frames, mirroring `pkg/tui` and `pkg/ui/slab` to avoid per-frame heap churn).
2. `hema-kernel` diffs the new tree against the previous committed generation by stable `NodeId`:
   - **Connected to `hema-host` (local or over SSH)**: Emits a compact binary `ScenePatch` (only mutated nodes/props + declarative `MotionSpec`), compresses with `pkg/lz4` using a pre-seeded HemaTUI dictionary, and streams it on the `Scene` channel.
   - **Running in a classic terminal**: Routes the exact same scene tree through `hema-fallback`:
     - Layout resolves to integer cell coordinates via `pkg/tui` / `pkg/terminal`.
     - `v.canvas(...)` rasterizes offscreen via `pkg/bitmap` / `pkg/image` and transmits via **Kitty Graphics (`U+10EEEE` placeholders if inside `tmux`) → Sixel → Sub-cell Unicode (`subcell.blood`)**.
     - `v.layer(...)` maps to z-ordered modal overlays with crisp box borders.
     - `v.pty_pane(...)` multiplexes or hands through cleanly.
3. User interactions (hover, smooth wheel scroll, split drag, spring transitions, window focus) execute **locally in `hema-host` at 60–120 fps**; only semantic `Msg` events and viewport-window requests cross the wire back to the app.

---

## 4. Compositor, Layering & Motion Design

### Layering Model
`hema-host-core` maintains explicit compositing layers:
- **Base Surface (`z = 0`)**: Tiled workspace (splits, tabs, docked panels, embedded `pkg/ui/terminal` PTY panes).
- **Floating Windows (`z = 10..49`)**: Draggable, resizable tool windows with drop shadows and rounded clips.
- **Popovers & Menus (`z = 50..89`)**: Anchored overlays with collision avoidance.
- **Modals & Command Palettes (`z = 90..199`)**: Scrim/backdrop blur, focus trapping, Escape dismissal.
- **Toasts & HUDs (`z = 200+`)**: Non-blocking transient notifications.

### Zero-Jitter Client Motion
- Every animated property (`opacity`, `translate_x`, `translate_y`, `scale`, `split_ratio`, `scroll_offset`) is driven by **`pkg/motion`'s closed-form `Spring` / `Segment` / `Ease`** inside `hema-host-core`.
- Because `pkg/motion.spring` is closed-form and supports exact `retarget_at` from current position and velocity, interrupting an animation mid-flight (even when a new delta arrives late over a 150 ms SSH link) produces zero snapping or visual pops.
- Motion respects reduced-motion accessibility settings (`MotionPolicy.Reduced` collapses springs to instant or short opacity fades).

---

## 5. Verification & Testing Architecture

Because HemaTUI's hardest failure modes live in **wire framing, SSH disconnects, backpressure, tree diffing, and focus routing**, verification is built into the architecture from Milestone 1:

1. **Finite-State Model Checking (`pkg/verify`)**:
   - Model the handshake state machine (`RawTty → Probing → HemaActive | FallbackActive → Closing`), channel multiplexer flow control, and scene generation ack/recovery protocol.
   - Exhaustively prove invariants across all reachable states:
     - *No terminal corruption*: if handshake fails or times out, terminal cleanly restores raw/cooked mode with zero stray binary bytes.
     - *Reconciliation soundness*: applying any sequence of diffs `apply(S0, diff(S0, S1)) == S1` with zero orphan nodes or leaked IDs.
     - *No multiplexer deadlock*: a stalled PTY channel can never starve Control or Input channels.
2. **Deterministic Concurrency (`std.tasks.Tasks.Deterministic` + `provide`)**:
   - Inject virtual clocks and simulated lossy/high-latency pipes (e.g., 200 ms RTT, bursty MTU fragmentation, sudden EOF) to test frame pacing, resize debouncing, and reconnect recovery deterministically with zero flakiness.
3. **Property-Based Fuzzing & Shrinking (`std.Tape`)**:
   - Fuzz the binary frame decoder, LZ4 delta decoder, and scene patch applier against truncated, corrupted, oversized, or hostile payloads (enforcing strict memory/node/depth budgets).
4. **Snapshot & Dual-Backend Conformance Tests**:
   - Run the same `hema-kit` widget tests against both headless `hema-host-core` (`ui.Scene`) and `hema-fallback` (`tui.Harness`) to guarantee functional parity across Terminal 2.0 and classic terminals.

---

## 6. Security & Pre-Alpha Risk Boundaries

- **SSH Transport Only via System `ssh`**: `hema-transport` spawns the OS `ssh` binary (`ssh -T` / `ssh -t` as needed) with clean argv passing (never shell interpolation). Blood's `std.crypto` and `pkg/tls` are strictly forbidden in `workspace.blood` dependencies.
- **Strict Wire Budgets**: `hema-proto` enforces hard caps on frame size, decompressed LZ4 output (`MAX_PATCH_BYTES`), scene node count, nesting depth, and cached media bytes (mirroring `pkg/vt`'s Kitty image reclamation bounds) to prevent remote processes from OOMing the local client.
- **Host Isolation**: Upstream Blood `pkg/ui` API changes are isolated strictly inside `apps/hema_host` and `apps/hema_host_web`. `hema-proto`, `hema-kernel`, and `hema-kit` never import `pkg/ui` windowing APIs directly.
- **Future Extension Seam (Not MVP)**: Sandboxed WASM micro-modules for 0 ms local filtering/validation can be added later as an optional `Channel.Script` capability without changing the core scene graph.
