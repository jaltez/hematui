# Mobile Clients, Flaky Networks & Resumable Multi-Viewport Architecture

Existing mobile SSH clients (Termux, Moshi, Herdr Mobile) do not break when connecting to a HemaTUI app—thanks to in-band `APC` + `DA1` capability negotiation, they drop cleanly into classic ANSI fallback. More importantly, examining *why* apps like Moshi and Herdr Mobile exist exposes three structural requirements that a desktop-only Terminal 2.0 design would miss.

---

## 1. Compatibility with Existing Mobile SSH Clients

| Mobile Client | Architecture | Behavior with HemaTUI | Key Technical Constraint |
|---|---|---|---|
| **Termux** | Android Linux userland + VT emulator + OpenSSH | Drops to clean narrow-screen ANSI `hema-fallback` (stock `termux-app` lacks mainline Kitty/Sixel) | Local Linux userland can run an SSH tunnel or local WebSocket-to-SSH bridge for the HemaTUI PWA |
| **Moshi** | Mobile SSH / Mosh / ET client with native surfaces (`moshi-hook` over `tmux`/Herdr) | Incompatible over Mosh; ANSI fallback over SSH | **Mosh SSP** syncs a character cell grid, *not* a raw byte stream, and strips custom/graphics protocols |
| **Herdr Mobile** | Native mobile client over SSH to `herdr-core` (OSC 7501 Inbox, non-resizing remote views) | Workspace stays native in Herdr; individual pane degrades cleanly to ANSI fallback | Tied to `herdr-core`; highlights the need for **non-resizing multi-client viewports** |

---

## 2. Three Structural Requirements Baked Into HemaTUI

### A. Resumable State-Synchronized Transport (Solving the Mosh / Wi-Fi↔5G Trap)
Desktop SSH assumes a stable TCP connection. Mobile connections drop constantly across Wi-Fi/5G handoffs and app backgrounding, while Mosh cannot carry a binary scene graph because SSP models only character cells.

**HemaTUI's Solution — Scene-Graph SSP:**
Because `hema-kernel` already maintains a pure retained `SceneTree` and pure `diff_trees(old, next)`, HemaTUI achieves Mosh-grade resilience *at the scene-graph level*:
- Every remote session has a durable `SessionId` and monotonic committed `gen: u64`.
- On reconnect (over a fresh `ssh` reconnect, Eternal Terminal, or a WebSocket-to-SSH bridge), the client sends:
  ```text
  Control.Resume { session_id, client_id, last_acked_gen, viewport }
  ```
- The server retains a bounded ring buffer of committed generations (or diffs against the client's `last_acked_gen` snapshot) and streams only the minimal LZ4 catch-up `ScenePatch` (or a single compressed snapshot if the client fell past the history window).
- Transport stays cleanly decoupled from encryption: standard OpenSSH / ET / Tailscale / WSS handles security; `hema-proto` handles seamless state resumption.

### B. Semantic, Responsive Primitives (Never Fixed Pixel Coordinates)
Multi-column desktop layouts, hover-only interactions, and dense menus fail on 6-inch touch screens. `HemaProto` enforces **semantic intent** over fixed coordinates:
- Every client advertises a `ViewportProfile`:
  - `class`: `Wide` (desktop) | `Medium` (tablet / narrow split) | `Compact` (phone)
  - `pointer`: `Fine` (mouse/trackpad) | `Coarse` (touch)
  - `cols`, `rows`, `px_w`, `px_h`, `dpr`, `reduced_motion`
- The **exact same remote `SceneTree`** adapts natively per client:
  - `Split(sidebar, main)` → side-by-side resizable panes on `Wide`; **swipeable drawer or segmented tab view** on `Compact`.
  - `Layer(modal)` → centered dialog / anchored popover on `Wide`; **draggable bottom sheet** on `Compact`.
  - `Button` / interactive rows → crisp keyboard focus + hover tint on `Fine`; **≥ 44 pt touch targets** with press feedback and zero hover-only actions on `Coarse`.

### C. Independent Multi-Client Viewports (Non-Resizing Mobile Peek)
Inspired directly by Herdr Mobile's non-resizing remote views, `hema-kernel` decouples the **shared semantic scene** from **per-client viewports**:
- Multiple clients (e.g., a 4K desktop `hema-host` and a phone `hema-host-web` PWA) can attach to the same remote `SessionId` concurrently with distinct `ClientId`s.
- Each client computes its own layout, scroll position, and responsive drawer/sheet presentation locally—**attaching from a phone never resizes or corrupts the desktop layout**.
- For embedded `PtyPane`s, only the designated `primary_pty_controller` (or an explicit takeover action) changes the underlying POSIX/ConPTY `WinSize`, preventing a phone peek from mangling a desktop `vim`/`tmux` grid.

---

## 3. Replacing Brittle Hooks with First-Class Semantic Surfaces

Purpose-built mobile clients like Moshi (`moshi-hook`) and Herdr (`OSC 7501`) exist because VT100 cannot express structured developer workflows—so each client hardcodes parsers and hooks for specific CLIs (Claude Code, Codex, OpenCode, etc.).

HemaTUI closes that gap at the kit/protocol layer by standardizing canonical high-value technical patterns on top of our closed core:
- **`DiffView`**: Structured unified/side-by-side hunk viewer (side-by-side on desktop `Wide`, compact stacked diff with swipeable hunks on mobile `Compact`, clean colored diff in ANSI fallback).
- **`ApprovalCard`**: Structured confirmation/permission card (summary, command/diff preview, primary Approve / Reject / Edit actions—usable with keyboard chords on desktop or thumb tap on mobile).
- **`StatusInbox`**: Structured notification/task stream for background agents and long-running jobs (replacing ad-hoc `OSC 7501` side-channels).
- **`MediaPreview`**: Content-addressed image preview pulled over `Channel.Assets` only when a host asks for it (so a phone peek never downloads desktop-only imagery). *v0.1 (protocol v2) renders on the native `hema-host` via `pkg/image`; the PWA shows `alt_text` until `pkg/ui/web` gains texture upload, and pinch-zoom/pan is still open — see [03-roadmap.md](03-roadmap.md#open-items).*

Any remote CLI declaring these via `hema-kit` automatically gets native UX across desktop, mobile PWA, and future native mobile clients—with zero terminal scraping.

---

## 4. Three-Tier Mobile Rollout Strategy (All-Blood)

HemaTUI does not depend on Termux, Moshi, or third-party terminal apps implementing `HemaProto` on day one:

1. **Tier 1 — Zero-Setup Classic Fallback (Available Today)**
   - Inside Termux, Moshi, Herdr Mobile, or stock mobile SSH apps, `hema-kernel` sees no `HEMA` ack and serves a clean, responsive narrow-width ANSI UI via `hema-fallback` (`pkg/tui` + `pkg/terminal`).
2. **Tier 2 — Installable PWA via `pkg/ui/web` (WASM) — Immediate Rich Mobile UX**
   - Compile `hema-host-core` + Blood's `pkg/ui/web` to WebAssembly (Blood WASM binaries are ~25–27% smaller than Rust after gzip) and ship `apps/hema_host_web` as an installable mobile PWA.
   - Connects over a lightweight WebSocket-to-SSH bridge (or Tailscale / local Termux forward), delivering 60–120 fps touch animations, bottom sheets, swipeable drawers, and session resumption with **zero App Store friction**.
3. **Tier 3 — Native iOS & Android Shells (Post-v1 Protocol Stabilization)**
   - Blood's `pkg/ui` monorepo already includes `pkg/ui/ios` and `pkg/ui/android` host adapters. Once `HemaProto` stabilizes, wrap `hema-host-core` in dedicated native shells to add mobile-native sticky capabilities: hardware-backed biometric SSH keys, background push notifications (e.g., for `ApprovalCard` prompts), and native voice dictation.
