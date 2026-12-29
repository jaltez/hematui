# Upstream (anomalyco/blood) — what HemaTUI is waiting for

Tracked issues that block roadmap items, and the feature request we still have to file.
Blood is pre-alpha and moves fast: check these before working around anything.

| Topic | Upstream | State (2026-12-29) | Unblocks in HemaTUI |
|---|---|---|---|
| `-fno-gnu-inline-asm` breaks `pkg/ui` C sources on Clang ≥ 19 (Blood 0.0.23) | [#229](https://github.com/anomalyco/blood/issues/229), fix [#6534](https://github.com/anomalyco/blood/pull/6534) | Fixed on `dev`, shipped in **v0.0.24** ("asm-free Linux `.blood.deplibs`") | Retiring the `BLOOD_CC` shim and pinning CI to Clang 18 — needs the toolchain upgrade to ≥ 0.0.24 |
| `ui.web` never draws `v.image` / `v.icon` (images plane is hashed, never sampled) | [#5875](https://github.com/anomalyco/blood/issues/5875), [#2360](https://github.com/anomalyco/blood/issues/2360), [#10786](https://github.com/anomalyco/blood/issues/10786) | Open | `MediaPreview` on the PWA (today it shows `alt_text`) |
| Kitty/Sixel wire encoders in `pkg/terminal` | [#3227](https://github.com/anomalyco/blood/issues/3227) | Open (targeting OpenTUI) | Could replace `hema_fallback/pixel_proto.blood` encoders |
| `pkg/tui` render/layer hooks (proposal incl. `run_decorated` / `run_layered`) | [#10945](https://github.com/anomalyco/blood/issues/10945) | Open (third-party proposal) | Related to, but not the same as, our request below |
| **Post-flush raw-write hook with layout access in `pkg/tui`** | not filed yet | Draft: [pkg-tui-after-flush-hook.md](pkg-tui-after-flush-hook.md) | Kitty/Sixel runtime dispatch (roadmap Open Item 2) |

## Toolchain

We pin `toolchain: "0.0.23"`. Upstream has since shipped v0.0.24 (with the #229 fix and
breaking enum changes), v0.0.25 and **v0.0.26**; each release carries `share/migrations/UPGRADE.md`
and an API diff. Upgrading is its own task: expect migration rules and re-verify all 11 gates.
