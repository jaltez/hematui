# HemaProto v0.1 — Draft Wire Protocol Specification

`HemaProto` is the language-agnostic, binary multiplexed protocol connecting a remote (or local) HemaTUI application (`hema-kernel`) to a Terminal 2.0 client (`hema-host` / `hema-host-web`) over standard `stdin`/`stdout` (including SSH).

While HemaTUI's reference kernel, kit, and host are written 100% in **Blood**, keeping `HemaProto` clean, small, and self-contained allows future SDKs in Rust, Go, Python, or C to target `hema-host` without implementing a graphics engine.

---

## 1. In-Band Handshake & Zero-Corruption Fallback

When a HemaTUI application starts in a TTY or SSH session, it does not know whether the local terminal is `hema-host` or a standard terminal (Kitty, Ghostty, Windows Terminal, `tmux`, macOS Terminal.app, etc.).

### Handshake Sequence

```mermaid
sequenceDiagram
    participant App as Remote App (hema-kernel)
    participant Term as Local Terminal / hema-host

    App->>Term: DCS/APC Probe: ESC _ HEMA;v=1;caps=? ESC \ + DA1 fallback probe
    alt Local terminal is hema-host
        Term-->>App: APC Ack: ESC _ HEMA;v=1;caps=gpu,motion,pty,lz4;dpr=2.0;w=1440;h=900 ESC \
        App->>Term: Switch to Framed Binary Mode (Magic Header "HEMA\x00\x01")
        Note over App,Term: Multiplexed Binary Session Active
    else Standard terminal (e.g. Kitty, Windows Terminal, tmux)
        Term-->>App: Standard DA1 / Kitty probe reply (no HEMA Ack)
        Note over App: Handshake deadline expires (e.g. 120 ms, bounded by DA1 reply)
        App->>Term: Activate hema-fallback (Kitty+U+10EEEE -> Sixel -> Sub-cell Unicode)
    end
```

### Design Invariants
1. **Bounded Probe Latency**: Pairing the HemaTUI APC probe with a standard `DA1` (`ESC [ c`) sentinel means standard terminals reply immediately to `DA1`—so `hema-kernel` does **not** have to wait the full timeout before activating fallback (typically < 15 ms local, 1 RTT over SSH).
2. **Clean Exit**: On app exit or panic/signal, the binary session sends `Control.Close`, flushes, and restores TTY state via Blood's `std/rt/term_exit` abnormal-exit handlers.
3. **Explicit Override**: Environment/CLI flags (`HEMA_MODE=auto|proto|kitty|sixel|tui`) allow deterministic testing and debugging.

---

## 2. Binary Framing & Multiplexed Channels

Once `HemaActive` is negotiated, all traffic over `stdin`/`stdout` consists of length-prefixed binary frames:

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
| Channel (u8)  |  Flags (u8)   |        Stream ID (u16)        |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                     Payload Length (u32)                      |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                     Payload Bytes (0..N)                      |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

- **Header**: Fixed 8 bytes (little-endian).
- **Flags**:
  - `0x01` (`COMPRESSED_LZ4`): Payload is LZ4-compressed (optionally using the negotiated v1 HemaTUI static dictionary via `pkg/lz4`).
  - `0x02` (`DICT_LZ4`): Uses shared static UI dictionary for small patches (< 16 KiB).
  - `0x04` (`END_OF_FRAME` / `COMMIT`): Signals atomic scene frame boundary (equivalent to DEC 2026 synchronized update).
- **Hard Limits**:
  - `MAX_FRAME_WIRE_BYTES = 1 MiB` (chunk larger assets across sequential frames on the `Assets` channel).
  - `MAX_DECOMPRESSED_BYTES = 8 MiB`.

### Multiplexed Channels

| Channel ID | Name | Direction | Priority | Purpose |
|---|---|---|---|---|
| `0` | `Control` | Bidirectional | Highest | Capabilities, viewport/DPR metrics, window focus, theme/reduced-motion changes, flow-control credits, ping/pong, clean shutdown |
| `1` | `Scene` | App → Host | High | Atomic retained-tree patches (`ScenePatch`), font/style table updates, declarative `MotionSpec` triggers |
| `2` | `Input` | Host → App | Highest | Semantic `Msg` actions, keyboard (Kitty-grade key events + IME commits), pointer clicks/drags, viewport/vlist scroll-window requests, clipboard replies |
| `3` | `Pty` | Bidirectional | Normal (credit-paced) | Raw VT byte streams for embedded `PtyPane` widgets, keyed by `Stream ID`, plus resize (`WinSize`) & signal control |
| `4` | `Assets` | App → Host | Low (background, credit-paced) | Media preview bytes: `AssetChunk` frames (§2b), pulled by the host with `Control.AssetRequest` |

### 2b. Media Assets (protocol v2, pull-based)

A `Media` node names an asset by `asset_id`; the bytes are **not** pushed with the scene. Each host keeps its own cache and pulls what it lacks:

```text
host → app   Control.AssetRequest   { asset_id }                 (tag 10; once per asset per host)
app → host   Channel.Assets         AssetChunk × N               (credit-paced, see below)
app → host   Control.AssetUnavailable { asset_id }               (tag 11; unknown id → host stops asking)
```

`AssetChunk` payload (tag `1`): `str asset_id` (u16 len, ≤ `MAX_ASSET_ID_LEN` = 128) · `u8 mime` (1 PNG, 2 JPEG, 3 WebP, 4 GIF, 5 BMP, 6 QOI) · `u32 total_len` (≤ `MAX_ASSET_BYTES` = 4 MiB) · `u32 offset` · `u32 data_len` (≤ `MAX_ASSET_CHUNK_BYTES` = 240 KiB) · `data`. Chunks may arrive out of order; the host reassembles by `offset` and hands the asset to its renderer once complete. Hosts that cannot render images (`hema-host-web` until `pkg/ui/web` grows texture upload, classic terminals) simply show `alt_text` and never request the bytes.

### Flow Control (Preventing Head-of-Line Blocking)
- `Pty` and `Assets` channels use **credit-based flow control** (`Control.WindowUpdate(channel, stream_id, credits)`; the app runtime also refills one credit per loop iteration for legacy hosts that never grant any). A noisy `cat /dev/urandom` inside an embedded PTY pane can never starve `Control`, `Input`, or `Scene` updates.
- `Scene` frames carry monotonic `gen: u64` sequence numbers; the host echoes `Ack(gen)` so the app can pace updates under high WAN latency (coalescing intermediate redraws instead of queuing stale frames).

### Session Resumption & Multi-Client Viewports (Mobile-Ready)
- **Resumable Sessions (`Control.Resume`)**: Because mobile networks drop frequently and Mosh's cell-grid SSP cannot carry binary scene graphs, every session carries a `SessionId` and monotonic `gen`. On reconnect (SSH reconnect, Eternal Terminal, or WSS bridge), the client sends `Control.Resume { session_id, client_id, last_acked_gen, viewport }` and receives a minimal LZ4 catch-up delta (or full compressed resync if evicted).
- **Independent Multi-Client Viewports**: Multiple clients (e.g., desktop `ViewportClass.Wide` + mobile `ViewportClass.Compact`) can attach to the same session without resizing each other. Layout primitives remain strictly semantic (`Split` → side-by-side on `Wide`, swipeable drawer/tabs on `Compact`; `Layer` → centered modal on `Wide`, bottom sheet on `Compact`), and embedded `PtyPane` `WinSize` updates are gated to the designated primary controller.

---

## 3. Closed Scene-Graph Primitive Catalog (v0.1)

To avoid rebuilding a browser while covering rich developer/OS-style TUIs, v0.1 defines **13 core node kinds** (`hema.proto.NodeKind`, ids `0..=12`):

| Node Kind | Purpose | Key Properties |
|---|---|---|
| `Box` | Flex/column/row/grid container | `dir` (row/col/stack/grid), `gap`, `pad`, `size` (auto/fill/px/frac), `bg`, `border`, `radius`, `shadow`, `clip`, `scroll` (none/x/y/both) |
| `Split` | Interactive resizable split pane | `axis`, `ratio`, `min_a`, `min_b`, `handle_style`; client handles drag at 120 fps and reports final/throttled ratio |
| `Layer` | Z-ordered overlay / modal / floating window | `z_index`, `anchor` (viewport/node/floating), `backdrop_blur`, `scrim_color`, `trap_focus`, `draggable` |
| `Text` | Styled proportional or monospace text | `runs` (font family: UI/Mono, weight, size, color, underline/strike), `wrap`, `selectable`, `ellipsis` |
| `Button` / `Interactive` | Clickable / focusable control region | `action_id`, `hover_style`, `active_style`, `focus_ring`, `disabled`, `cursor` |
| `Input` | Native-IME text / code input field | `value`, `placeholder`, `selection`, `multiline`, `masked` (password), `syntax_lang` (optional) |
| `VList` | Virtualized high-volume list/table | `total_count`, `item_height` (fixed or estimated), `overscan`, mounted child slice; client scrolls locally and requests new window ranges on demand |
| `Canvas` | Retained 2D vector / plot surface | Compact vector command list (`MoveTo`, `LineTo`, `QuadTo`, `CubicTo`, `Rect`, `Circle`, `Text`, `Fill`, `Stroke`, `Clip`) + optional local pan/zoom flag |
| `Media` | Raster image asset reference (pull-based preview) | `asset_id`, `alt_text`, `media_fit` (contain/cover/pixel), `px_w`, `px_h` — *protocol v2: these five fields are wire-encoded only for `Media` nodes; bytes travel on `Channel.Assets` (§2b)* |
| `PtyPane` | Embedded classic VT100/xterm terminal | `pty_stream_id`, `theme`, `font_size`, `scrollback_limit` — rendered locally by `pkg/vt` |
| `DiffView` | Structured unified diff hunk viewer | `title`, `lines` (prefix-tagged `@@`/` `/`-`/`+`) |
| `ApprovalCard` | Structured confirmation / permission card | `title`, `command`, `risk_badge`, primary `action_id` (approve) + `secondary_action_id` (reject) |
| `StatusInbox` | Notification / background-task stream | `title`, `lines` as `ok|…` / `run|…` / `err|…` tagged items |

> **Wire shape (as implemented, protocol v2).** Every `SceneNode` carries one flat `NodeProps` struct — `title`, `text`, `badge`, `action_id`, `secondary_action_id`, `dir`, `gap`, `pad`, `z_index`, `split_ratio_bp`, `selected`, `disabled`, `bold`, `dim`, `border`, `enter_motion`, `pty_stream_id`, `series: Vec<u16>` (`MAX_SERIES_LEN` 256), `lines: Vec<str>` (`MAX_LINES_LEN` 512) — rather than per-kind property bags. For `Media` nodes only, five extra fields follow (`asset_id`, `alt_text` as length-prefixed strings, `media_fit` u8, `px_w`/`px_h` u16), so every other node kind is byte-identical to v1. Richer per-kind props, style interning and bitmask partial updates remain design targets.

---

## 4. Scene Patching & Declarative Motion

### Atomic `ScenePatch` Operations
Each committed `Scene` update carries a generation `gen` and a compact list of operations:

> **v0.1 wire shape (as implemented).** `PatchOp = Create(SceneNode) | Update(SceneNode) | Remove(NodeId) | Animate { id, preset, delay_ms }` with `MotionPreset = Instant | Pop | Snap | Glide | Crisp | Exit`; the structural differ emits whole-node `Update`s; re-parenting changes the path-hashed `NodeId` and therefore appears as `Remove` + `Create`, and reordering under the same parent is an `Update`. The following richer op set is the design target:
- `UpsertStyle(style_id, StyleDef)` / `DropStyle(style_id)` (deduplicated style interning)
- `CreateNode(node_id, kind, parent_id, index, props)`
- `UpdateProps(node_id, prop_mask, changed_props)` (bitmask-encoded partial updates)
- `MoveNode(node_id, new_parent_id, new_index)`
- `RemoveNode(node_id)` (recursively detaches subtree; triggers `exit` motion if configured before final GC)
- `Animate(node_id, prop, target_value, MotionSpec)`

### `MotionSpec` (1:1 with Blood `pkg/motion`)
```text
MotionSpec =
  | Instant
  | Spring { preset_or_params: MotionToken | (omega: f32, zeta: f32), delay_ms: u16 }
  | Ease   { curve: Snap | Whip | Glide | Crisp | Exit, duration_ms: u16, delay_ms: u16 }
```
- The host resolves `MotionSpec` locally against the display refresh clock using `pkg/motion`'s closed-form solver.
- Nodes can also declare `enter` and `exit` `MotionSpec`s so mounting/unmounting modals, toasts, and rows animate automatically with zero extra server messages.

---

## 5. Graceful Fallback Matrix

When `hema-kernel` connects to a non-HemaTUI terminal, it probes standard terminal capabilities (`DA1`, Kitty query, `TERM`/`TMUX`/`WT_SESSION` heuristics) and picks the highest tier automatically:

| Tier | Target Terminals | Text & Layout | `Canvas` / `Media` | `Layer` / `Split` | `Motion` |
|---|---|---|---|---|---|
| **Tier 0: `HemaProto`** | `hema-host` (native GPU), `hema-host-web` (WASM) | Native proportional + mono GPU text, pixel scroll | GPU vector paths & cached RGBA/SVG | True z-index, rounded clips, shadows, backdrop blur | Full 60–120 fps client `pkg/motion` springs |
| **Tier 1: Kitty + Placeholders** *(encoders ready, runtime dispatch blocked on a `pkg/tui` after-flush hook — see roadmap)* | Kitty, Ghostty, WezTerm, Konsole, recent iTerm2 (incl. inside `tmux` via `U+10EEEE`) | `pkg/tui` + `pkg/terminal` cell grid | Offscreen raster → Kitty Graphics (`t=d`, zlib, persistent IDs) | Z-ordered cell compositor with box borders | Lightweight step-throttled transitions or instant |
| **Tier 2: Sixel** *(encoder ready, dispatch blocked as above)* | Windows Terminal ≥ 1.22, foot, `tmux` (Sixel) | `pkg/tui` + `pkg/terminal` cell grid | Offscreen raster → 256-color Sixel | Z-ordered cell compositor | Instant (reduced motion) |
| **Tier 3: Sub-cell Unicode** | macOS Terminal.app, GNOME Terminal, minimal SSH | `pkg/tui` + `pkg/terminal` (TrueColor / 256 / 16-color fallback) | braille area chart (2 samples/cell, 8 levels) ≥ 60 cols, block sparkline below | Z-ordered cell compositor | Instant |
