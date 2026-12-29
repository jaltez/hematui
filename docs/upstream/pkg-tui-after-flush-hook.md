<!-- Draft for https://github.com/anomalyco/blood/issues/new?template=feature_request.md — file from the maintainer's account. -->

**Problem**

I am placing Kitty Graphics / Sixel images from a `pkg/tui` app (a fallback renderer for a
remote-UI protocol) and need to write raw escape sequences to the terminal **after a frame has
been flushed**, positioned at a node's cell rectangle. Today that is not possible from outside
`tui.run`:

- `tui.run` owns the loop and the `terminal.Host`; the building blocks (`run_with_host`,
  `open_host`, `dispatch_events`, `drain_rx_batch`) are private, and `Runtime.modes` / `keys` /
  `rx` are private fields, so a faithful custom loop cannot be rebuilt from the public API.
- `draw` and `on_event` never see the layout. `Runtime.node_rect(id)` / `node_inner_rect(id)`
  give exactly the rectangle I need, but they are only reachable outside `tui.run`.
- `Runtime.render_with_canvas`'s `after_paint` gets the `terminal.Grid` (cells), which cannot
  carry an APC graphics upload (`ESC _ G … ESC \`) or a Sixel DCS, and runs *before* encoding.
- Writing raw bytes to stdout from inside `draw` works for cursor-neutral uploads but races
  with the encoder's cursor positioning for anything that must land at a cell.

Concretely: after `rt.flush(mut h)` I want to emit
`CSI <row>;<col> H` + `ESC _ G a=t,i=<id> … ESC \` (or a Sixel payload) for the rect of a
`Canvas`-like node, every frame that node is on screen, without forking the loop.

Version: `blood 0.0.26 (#9278c48e)` on Linux x86_64 (Ubuntu 22.04, Clang 20); the private
helpers listed below are the same on 0.0.23 and 0.0.26.

**Proposed behavior**

An optional post-flush callback on `tui.run` (or a sibling entry point) that receives the
runtime (for layout queries) and the host (for raw writes), once per flushed frame, with the
cursor parked wherever `flush` leaves it:

```blood
pub fn run_with_after_flush<S: std.Storable, Msg: std.Portable + std.Clone + std.Storable>(
    mut rt: Runtime<Msg>,
    mut state: S,
    config: RunConfig,
    wch: terminal.WakeChannel,
    rx_ch: std.sync.Channel<Msg>,
    draw: |mut S, mut View<Msg>| -> (),
    on: |mut S, move Msg| -> Action,
    on_event: |mut S, terminal.Event, [u8]| -> Action,
    // Called right after a successful `flush` (before `poll_host`), so the frame is on screen.
    after_flush: |Runtime<Msg>, mut terminal.Host| -> (),
) -> i32 needs { terminal.HostSys, terminal.TermWakeCtlSys, std.os.Libc, std.os.ExitCleanup } {
    …
    if !rt.flush(mut h) { status = 1; break }
    after_flush(rt, mut h)
    …
}
```

`tui.run` would simply pass a no-op. Read-only `Runtime` access is enough (`node_rect`,
`node_inner_rect`, `node_count`); the callback writes through `terminal.Host.write(frame)`.

With this, a Kitty image flow becomes: upload once (`a=T`, cursor-neutral) from `draw` or
`after_flush`; every frame, `after_flush` positions with `CSI row;col H` and sends the placement
command (or a Sixel payload) for `node_rect(canvas_id)`. Sixel and Kitty placements never touch
the cell grid, so the diff encoder stays consistent.

**Alternatives**

- *Fork the loop*: not possible without the private helpers listed above, and it would drift.
- *Unicode placeholders in the grid* (`U+10EEEE` + row/col): tmux-safe, but a placeholder is
  three code points in one cell, which the cell grid does not model, and the transmit/display
  APCs still need a raw write.
- *`render_with_canvas.after_paint`*: cells only, pre-encode, no host.
- Today we fall back to braille charts, which is what this request would let us upgrade.
