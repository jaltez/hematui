# Upstream (anomalyco/blood) — what HemaTUI is waiting for

Tracked issues that block roadmap items, and the feature request we still have to file.
Blood is pre-alpha and moves fast: check these before working around anything.

| Topic | Upstream | State (2026-12-29) | Unblocks in HemaTUI |
|---|---|---|---|
| `-fno-gnu-inline-asm` breaks `pkg/ui` C sources on Clang ≥ 19 (Blood ≤ 0.0.23) | [#229](https://github.com/anomalyco/blood/issues/229), fix [#6534](https://github.com/anomalyco/blood/pull/6534) | Fixed, shipped in v0.0.24 | ✅ Done — we pin 0.0.26; no shim, CI no longer bound to Clang 18 |
| `ui.web` never draws `v.image` / `v.icon` (images plane is hashed, never sampled) | [#5875](https://github.com/anomalyco/blood/issues/5875), [#2360](https://github.com/anomalyco/blood/issues/2360), [#10786](https://github.com/anomalyco/blood/issues/10786) | Open | `MediaPreview` on the PWA (today it shows `alt_text`) |
| Kitty/Sixel wire encoders in `pkg/terminal` | [#3227](https://github.com/anomalyco/blood/issues/3227) | Open (targeting OpenTUI) | Could replace `hema_fallback/pixel_proto.blood` encoders |
| `pkg/tui` render/layer hooks (proposal incl. `run_decorated` / `run_layered`) | [#10945](https://github.com/anomalyco/blood/issues/10945) | Open (third-party proposal) | Related to, but not the same as, our request below |
| **Post-flush raw-write hook with layout access in `pkg/tui`** | not filed yet | Draft: [pkg-tui-after-flush-hook.md](pkg-tui-after-flush-hook.md) | Kitty/Sixel runtime dispatch (roadmap Open Item 2) |

## Toolchain

We pin `toolchain: "0.0.26"` (migrated from 0.0.23 on 2026-12-29 in PR #1: `std.bytes.Writer` → `Vec<u8>`,
`tui.Color` → `ui.tokens.PackedColor`, `vt.Style.fg()`, declared test deps, lock re-pinned with
`blood pkg update`). Each upstream release carries `share/migrations/UPGRADE.md`, an API diff and
an `blood rewrite --to <ver>` preview; budget a short migration and re-run all 11 gates per bump.
