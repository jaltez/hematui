# Seed Investigation: From Text TUIs to a Blood-Based Terminal 2.0

This document captures the foundational technical investigation that seeded **HemaTUI**. It explains why existing terminal graphics approaches hit hard walls over SSH and across operating systems, why a **retained-mode scene graph** solves the root problem, and why **Blood** is the chosen implementation language.

---

## 1. The Limits of Current Terminal Graphics

Modern terminals are no longer strictly ASCII cell grids. Three techniques exist today for rendering richer visuals inside (or alongside) a terminal:

| Approach | Visual Quality | Performance | Cross-OS Compatibility | SSH Viability | Primary Bottleneck |
|---|---|---|---|---|---|
| **Kitty Graphics Protocol (KGP)** | Native RGBA pixels, alpha, `z-index` layers | Very high locally (60–120 fps via SHM); 10–30 fps bounded regions over SSH | Medium-High (Kitty, Ghostty, WezTerm, Konsole, recent iTerm2; **not** Windows Terminal) | High (`t=d` + compression + cached image IDs) | Base64 (+33%) + bitmap bandwidth over WAN; server-driven frames break under ping |
| **Sixel** | Native pixels, max 256-color palette | Medium (quantization cost) | High (includes Windows Terminal ≥ 1.22, tmux, WezTerm, foot, Konsole) | High for static visuals; heavy for motion | Palette quantization & lack of layering/compositing |
| **iTerm2 Inline (OSC 1337)** | Native pixels | Static images only | Medium (iTerm2, WezTerm, VS Code terminal) | High for static images | No layering, deltas, or compositing |
| **Sub-cell Unicode + 24-bit TrueColor** | Low-Medium (2×2 quadrants, 2×3 sextants, 2×4 Braille) | Very high, minimal bytes | Universal | Total | Low effective resolution |
| **Native GPU Window ("Pseudo-TUI")** | Full OS-grade (proportional fonts, shadows, 120 fps) | Maximum (direct GPU) | Total via native binary | None unless paired with a remote protocol | Drops SSH / existing terminal workflow unless decoupled |

### SSH & Multiplexer (`tmux` / `screen`) Realities
- Over SSH, local shared memory (`SHM`) and file-path image transfers disappear; everything travels inline over `stdout` (Base64-encoded unless using a dedicated binary framing mode).
- Compression (`zlib` / `lz4` / PNG) and persistent image IDs with partial updates are mandatory for pixel graphics over SSH.
- `tmux` intercepts the screen grid and breaks naive passthrough images across splits/scrolls. The modern workaround in Kitty Protocol is **Unicode Placeholders (`U+10EEEE`)**: upload image once by ID, print placeholder cells as regular text so `tmux` clips and scrolls them natively, and let the outer terminal replace cells with pixels.
- Even with every pixel optimization, **server-driven animations, smooth window dragging, proportional typography, and instant resize reflow hit an architectural ceiling** over SSH because the server is still rasterizing or laying out frames across network RTT.

---

## 2. The Terminal 2.0 Paradigm Shift

To get **app-grade UX**, **smooth transitions/animations**, **true layering**, **window/layout control**, **SSH compatibility**, and **cross-OS reach** simultaneously, the wire boundary must change:

> **Stop streaming character cells or bitmaps. Stream a retained-mode scene graph and compressed state deltas; delegate layout, compositing, input responsiveness, and 60–120 fps animations to the client GPU.**

### Why Retained-Mode Wins Over Existing Remote Display Models

| Model | Wire Payload over SSH | Network Animations | Resize & Layout | Bandwidth |
|---|---|---|---|---|
| Classic TUI + Kitty/Sixel | Text + bitmaps | Limited by ping & server CPU | Slow (server recalculates) | Medium–High on visual changes |
| X11 Forwarding | Drawing primitives + sync round-trips | Poor over WAN | Slow | High (latency-sensitive) |
| VNC / RDP / Waypipe | Video stream / pixel tiles | Bandwidth-bound | Re-encodes frames | Very high |
| **Terminal 2.0 (HemaTUI)** | **Semantic nodes, vector paths & `lz4` deltas** | **Native on client GPU (0 ms local lag)** | **Instant on client** | **Minimal (kilobytes)** |

### How Each UX Requirement Is Solved
1. **App-like TUIs**: Remote processes emit semantic nodes (`Panel`, `Button`, `List`, `Text`, `Canvas`, `Input`, `PtyPane`) instead of box-drawing characters (`┌──┐`). The client renders mixed proportional + monospace typography, rounded borders, elevation/shadows, SVG/vector paths, pixel-smooth scrolling, native clipboard, and OS IME.
2. **60–120 fps Transitions & Animations over High Ping**: The server *never* streams animation frames. It declares intent (e.g., *"spring-animate node #42 opacity 0→1 and translateY 12→0 using `POP.enter`"*). Only tens of bytes cross SSH; the client interpolates locally on GPU.
3. **Layering & Fluid Inspection**: Every retained node carries stable `id`, `z-index`, opacity, clip rect/radius, and compositing effects (e.g., backdrop blur for palettes/modals). Pan, zoom, hover, and virtual scroll execute locally at 120 fps; the server is queried only for new data windows.
4. **Native Windowing & Layouts**: Client-side Flexbox/Grid layout + tiling, tabs, splits, and floating overlays replace `tmux` text-chopping hacks. Classic shells (`bash`, `zsh`, `vim`, `htop`) run inside an embedded VT100/PTY widget.
5. **Transparent SSH & Cross-OS**:
   - Transport rides over standard system `ssh` `stdin`/`stdout` via an in-band handshake into a multiplexed binary stream—zero extra ports, full compatibility with SSH keys, agents, and `ProxyJump`.
   - Remote apps need zero GPU, X11, or Wayland dependencies (runs cleanly on minimal Linux VPS/containers).
   - Automatic degradation ensures the same binary remains usable in standard terminals (Kitty, Ghostty, WezTerm, Windows Terminal, macOS Terminal.app, `tmux`).

---

## 3. Architectural Commitments & Tradeoffs

Three inherent constraints must be engineered into HemaTUI from day one:

1. **Client Adoption & Fallback**: Enhanced rendering requires the HemaTUI client (native desktop or WebAssembly). Whenever a user launches a HemaTUI app inside a standard terminal without a `HemaProto` handshake, `hema-kernel` **must automatically degrade** through:
   `HemaProto (Terminal 2.0)` → `Kitty Graphics (+ U+10EEEE)` → `Sixel` → `Sub-cell Unicode + TrueColor (pkg/tui)`.
2. **Remote State Round-Trip Latency**: Local scroll, hover, focus, resize, and animations have 0 ms latency, while remote data fetches still pay 1 RTT. For latency-critical local interactions (instant fuzzy filtering, form validation, canvas brushes), the protocol leaves an extension seam for future **sandboxed WebAssembly micro-modules** pushed by the server.
3. **Avoid Rebuilding a Browser**: Supporting full DOM, CSS, and arbitrary JS recreates Electron with worse compatibility. HemaTUI deliberately restricts itself to a **closed, fast, predictable catalog of primitives** tailored to developer and technical applications.

---

## 4. Why Blood (and Guardrails to Respect)

Comparing **Rust** vs. **Blood** (`anomalyco/blood`, pre-alpha `0.0.x`) for HemaTUI:

### Why Blood Fits HemaTUI Uniquely Well
- **Batteries-included monorepo aligned 1:1 with Terminal 2.0**:
  - `pkg/ui`: Native GPU-accelerated windowing, layout, text, layers, canvas, and controls (Metal on macOS, Vulkan/`wgpu-native` + FreeType/HarfBuzz on Linux, D3D12 in development on Windows).
  - `pkg/ui/web`: Reusable zero-import WebAssembly browser host adapter (12-plane frame snapshot + JS render/editor bridge), with WASM binaries ~25–27% smaller than Rust after gzip—providing immediate cross-OS and Windows reach.
  - `pkg/ui/terminal`, `pkg/vt`, `pkg/pty`: Pure-Blood VT500/xterm emulator (zero FFI/unsafe, dirty-row snapshots, Kitty media), embeddable GPU terminal pane widget, and cross-platform linear `Pty` (POSIX PTY + Windows ConPTY).
  - `pkg/tui` & `pkg/terminal`: Whole-cell integer retained-frame TUI toolkit, packed 16-byte cell grid, sub-cell glyphs (`subcell.blood`), diff encoder, Kitty keyboard/mouse decoder, and zero-C POSIX + Win32 Console host layer—ideal for the fallback pipeline.
  - `pkg/motion`: Pure-Blood zero-FFI closed-form springs (`Spring`, `Pose`, `Segment`, `retarget_at`), designer spring tokens (`INSTANT`..`CAMERA`), and analytic `Ease` curves (`snap`, `whip`, `glide`, `crisp`, `exit`).
  - `pkg/lz4`: Pure-Blood zero-`unsafe` LZ4 block & frame compression **with external dictionary support**, ideal for shrinking tiny scene-graph deltas over SSH.
- **Sub-second iteration**: `blood check` reuses incremental results (~0.2 s on Blood's own 3.6M-LOC repo) with no GC and no Rust lifetime (`'a`) friction in complex widget trees.
- **Built-in protocol verification**: Multiplexed remote UI protocols are notorious for subtle concurrency, disconnect, and reconciliation bugs. Blood's explicit capability/effect system (`needs` / `provide`), deterministic concurrency (`std.tasks.Tasks.Deterministic`), property testing with shrinking (`std.Tape`), and finite-state model checker (`pkg/verify`) let us formally verify the kernel and wire protocol without flaky network tests.

### Mandatory Guardrails (Pre-Alpha Hygiene)
1. **Never use Blood's crypto or TLS for SSH**: `std.crypto`, `pkg/tls`, `pkg/quic`, and derived packages are explicitly **unaudited** and not for production. HemaTUI **always** delegates transport encryption and authentication to the OS `ssh` binary as a child process over `stdin`/`stdout`.
2. **Pin the Blood compiler version**: Blood has no backward-compatibility guarantee before `1.0` and known gaps in the ownership checker. Pin the toolchain version in repo config and upgrade deliberately on dedicated branches.
3. **Decouple `hema-proto` and `hema-kernel` from `pkg/ui` internals**: Keep the wire protocol and functional core pure Blood (`caps: []`, zero FFI, zero `unsafe`) so upstream `pkg/ui` API churn only touches the thin `hema-host` adapter.
4. **Pragmatic Windows Strategy**: Leverage `pkg/terminal`'s Win32 Console backend + `pkg/pty`'s ConPTY for classic/fallback Windows terminal support immediately, `pkg/ui/web` (WASM) for rich Windows UX on day one, and adopt `pkg/ui`'s native D3D12 backend as it stabilizes.
