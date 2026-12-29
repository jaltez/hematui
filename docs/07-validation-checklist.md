# Validation Checklist — Real Devices & Terminals

CI proves the protocol, the kernels and the codecs headlessly (11 gates, 53 tests). It cannot see
a GPU window, a phone, or a real terminal. This checklist is the manual pass that closes that gap.
Run it on a milestone, or whenever `pkg/ui`, `pkg/tui` or `pkg/ui/web` change underneath us, and
record the outcome in the table at the end.

Everything here uses the binaries `scripts/verify-all.sh` leaves in `/tmp/hematui-verify`.

---

## 0. Setup (once per machine)

```sh
export PATH="$HOME/.blood/bin:$PATH"
cd hematui
blood pkg fetch                      # dependency provenance receipts (any fresh machine)
./scripts/verify-all.sh              # must print "ALL 11 VERIFICATION GATES PASSED" first
```

On a machine with Clang ≥ 19 see [06-developer-guide.md](06-developer-guide.md#1-prerequisites):
Blood 0.0.23 needs Clang ≤ 18 (or a `BLOOD_CC` wrapper dropping `-fno-gnu-inline-asm`), and
`wasm-ld` must match your Clang (`BLOOD_WASM_LD`).

---

## 1. Desktop GPU host (needs a display)

```sh
blood run hema.host.main -- --exec /tmp/hematui-verify/hema_demo --proto
```

A 1080×720 native window titled `HemaTUI — /tmp/hematui-verify/hema_demo` opens and syncs the
workbench over the same pipe `hema_demo --proto` uses in CI. Check:

- [ ] **Fonts & layout**: proportional UI text (not a cell grid), sidebar split at ~35 %,
      GPU-drawn sparkline bars, colored diff, approval card, status inbox, PTY pane.
- [ ] **Interaction**: `Sample Metric (+1)` increments `Ticks` and the sparkline; `Open Palette`
      opens the modal with a spring (≈17 frames at 60 fps, no snap); `Approve`/`Reject` flip the
      inbox to `ok|staging deploy approved` / `err|staging deploy rejected`.
- [ ] **Embedded PTY**: the pane shows a live `/bin/sh`; the `uname`, `ls` and `^C` buttons send
      to it; resize the window — layout relayouts, the shell keeps its size (desktop is primary).
- [ ] **Media**: `blood run hema.host.main -- --exec /tmp/hematui-verify/hema_demo --media`
      shows a 96×64 teal/amber chart image (decoded from PNG with `pkg/image`, uploaded as a GPU
      image) above the hint text; `(+1)` still works.
- [ ] Close the window: the child exits, no orphaned `sh` remains (`pgrep -af hema_demo` empty).

Record: GPU/backend if known (Metal / Vulkan / D3D12), any flicker, any text overflow.

---

## 2. PWA on a phone (Tier-2 mobile)

Serve the PWA and a backend from the desktop. Two options:

```sh
# A) Same Wi-Fi, LAN only — the bridge is unauthenticated (it prints a warning):
/tmp/hematui-verify/hema_ws_bridge --bind 0.0.0.0 --port 8787 \
    --pwa-dir /tmp/hematui-verify/pwa --exec /tmp/hematui-verify/hema_demo --proto
# B) Remote app over real ssh (no LAN exposure; bridge stays on 127.0.0.1):
/tmp/hematui-verify/hema_ws_bridge --port 8787 --pwa-dir /tmp/hematui-verify/pwa \
    connect ops@server -- /home/ops/hema_demo --proto
```

Find the desktop IP with `ip -4 addr` (option A) and open `http://<desktop-ip>:8787/` on the phone.

- [ ] **Compact layout**: `Compact` viewport — sidebar becomes a drawer behind `Show Sidebar`,
      the palette becomes a bottom sheet, hit targets feel ≥ 44 pt.
- [ ] **Live data**: `Live · gen N` badge; tapping `Sample Metric (+1)` bumps `gen`; the PTY
      pane streams; every control you tap answers (CI clicks one control end-to-end — this checks
      they all feel instant).
- [ ] **Reconnect (Wi-Fi ↔ 5G)**: toggle airplane mode for ~5 s and back. The badge shows
      `Reconnecting (500ms)…` with backoff, then returns to `Live · gen N` **without a reload**,
      and the scene is the current one (`Control.Resume` catch-up; CI proves the protocol, this
      proves the phone's browser actually resumes the socket).
- [ ] **Installability** (optional): service workers need a secure context. Option A over plain
      HTTP loads the app but is not installable. For install, tunnel from the phone:
      `ssh -L 8787:127.0.0.1:8787 user@desktop` (Termux) and open `http://localhost:8787/`, then
      *Add to Home Screen*; launch standalone once.

Known gaps on this surface (do not file as bugs): `Media` shows its alt text (`pkg/ui/web` has
no texture upload yet); pixel charts are GPU vector bars, not braille.

---

## 3. Classic terminals (Tier-3 fallback)

```sh
blood run hema.demo.main -- --interactive
```

Run it in each terminal you care about; `Tab`/`Shift+Tab` move focus, `Enter`/`Space` press,
`q` quits. The zero-flag form `blood run hema.demo.main -- --auto` must pick the same fallback
inside a terminal and HemaProto when piped into `hema_host`.

- [ ] **Kitty / Ghostty**: no flicker on resize; braille chart (2 rows) ≥ 60 cols.
- [ ] **GNOME Terminal / Terminal.app**: same; block sparkline when narrower than 60 cols.
- [ ] **tmux** (inside and outside a split): clean redraw after `C-b z`, detach/attach redraws.
- [ ] **Windows Terminal** (via `ssh` from Windows, or WSL): colors, box borders, no mojibake.
- [ ] **Termux on Android** (`ssh` to the desktop running `hema_demo --auto`): 42-col layout
      stacks the split vertically; `Status Inbox` wraps; `q` quits cleanly.
- [ ] **Narrow resize**: drag below 42 columns and back — the split stacks and unstacks.

---

## 4. Remote SSH — Phase 4 exit gate (the one measurement CI cannot do)

Prerequisites: a remote Linux x86-64 host you can `ssh` into. The `hema_demo` binary built by
gate 4 is dynamically linked against glibc; copy it (any glibc ≥ the build host's works):

```sh
scp /tmp/hematui-verify/hema_demo ops@server:~/hema_demo
# Headless probe first (must print ok=true ... exited_zero=true):
blood run hema.host.main -- connect ops@server --probe -- ~/hema_demo --proto
# Then the real window:
blood run hema.host.main -- connect ops@server -- ~/hema_demo --proto
```

Host keys follow your OpenSSH config (`known_hosts`, `ProxyJump`, agent) exactly as plain `ssh`
would; `--jump`, `--identity`, `--port` map to `-J`, `-i`, `-p`.

- [ ] **Interactive embedded shell over SSH**: type in the PTY pane, `vim`/`htop` render via
      `pkg/vt`, `^C` works, window resize does *not* mangle a remote `vim` (primary controller).
- [ ] **Bandwidth (idle)** — with the window open and untouched, sample the TCP counters twice
      60 s apart and subtract:

      ```sh
      ss -tin dst <server-ip> | grep -oE 'bytes_acked:[0-9]+|bytes_received:[0-9]+'
      ```

      Idle must stay under **10 KB/s** (≈ 600 KB per minute) in both directions; the scene only
      moves when something changes.
- [ ] **Bandwidth (interaction)**: 20 clicks on `Sample Metric (+1)` should add ≈ 20 × 133 B of
      scene payload (plus TCP/TLS overhead); the spring animation itself adds **0** bytes.
- [ ] **Feel**: palette/hover animations run at display refresh regardless of RTT; a click
      round-trips in one RTT.
- [ ] **Drop**: kill the connection for a few seconds (`ss -K dst <server-ip>`). Over `ssh` the
      child ends; the window stays open but stops updating. Automatic reconnect with
      `Control.Resume` is **not implemented in the native host yet** (the PWA does it) — record
      what you see so the roadmap item gets real requirements.

Record: RTT (`ping`), idle KB/s down/up, bytes per click, anything that broke.

---

## 5. Results

| Date | Commit | Surface | Device / terminal | Result | Notes |
|---|---|---|---|---|---|
| | | Desktop GPU host | | | |
| | | PWA | | | |
| | | Classic terminal | | | |
| | | Remote SSH | | | |

Anything that fails belongs in [03-roadmap.md](03-roadmap.md#open-items) (if it is a known gap)
or as an issue with the command, the terminal/version and a screenshot or `script` capture.
