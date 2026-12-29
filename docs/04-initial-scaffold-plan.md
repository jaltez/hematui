# Initial Scaffold Plan (Phase 0 → Phase 1 Vertical Slice)

> **Status (2026-12-29): complete.** Every step below landed in the initial commit `ed87464` (2026-12-26), and CI has been green since `3dc8cd0` (2026-12-29). This document is kept as the historical record of the scaffold; the file layout it sketches (`src/`, `tests/`) was flattened into package-root modules, and the current API lives in [06-developer-guide.md](06-developer-guide.md). Open work is tracked in [03-roadmap.md](03-roadmap.md#status-as-of-2026-12-29).

This document details the exact, concrete steps that took the empty repository root (`hematui/`) to a compiling, verified Blood workspace with the initial `hema-proto` and `hema-kernel` scaffolding in place.

---

## Step 1 — Install & Verify the Blood Toolchain

Install the pinned pre-alpha toolchain and verify prerequisites (`glibc 2.27+`, `clang 16+`, optional `wasm-ld` for Phase 5):

```sh
# 1. Verify system prerequisites
clang --version
ldd --version | head -n 1

# 2. Install Blood (official installer, pinned version)
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh --version 0.0.26
export PATH="$HOME/.blood/bin:$PATH"
blood pkg fetch

# 3. Record exact compiler version for pinning
blood --version
```

> [!IMPORTANT]
> The compiler version is pinned via `toolchain` in `workspace.blood` (`0.0.23` at scaffold time, `0.0.26` today), so upstream pre-alpha breaking changes never break builds unexpectedly.

---

## Step 2 — Initialize Git & Workspace Layout

Initialize the repository and create the modular Blood workspace directory structure:

```text
hematui/
├── README.md
├── .gitignore
├── workspace.blood
├── docs/
│   ├── 00-seed-investigation.md
│   ├── 01-architecture.md
│   ├── 02-protocol-spec.md
│   ├── 03-roadmap.md
│   └── 04-initial-scaffold-plan.md
├── packages/
│   ├── hema_proto/
│   │   ├── package.blood         # caps: [] (pure, zero FFI, zero unsafe)
│   │   ├── src/
│   │   │   ├── lib.blood         # namespace hema.proto exports
│   │   │   ├── types.blood       # NodeId, StyleId, NodeKind, Props, MotionSpec
│   │   │   ├── frame.blood       # 8-byte binary header, LZ4 frame/dict codec, budgets
│   │   │   ├── patch.blood       # ScenePatch ops & wire serialization
│   │   │   ├── handshake.blood   # In-band APC/DA1 handshake state machine
│   │   │   └── mux.blood         # 5-channel multiplexer + credit flow control
│   │   └── tests/
│   │       ├── frame_tests.blood     # Property tests (std.Tape) + budget bounds
│   │       ├── handshake_verify.blood# pkg/verify finite-state proof
│   │       └── mux_verify.blood      # pkg/verify no-deadlock / no-starvation proof
│   ├── hema_kernel/
│   │   ├── package.blood         # caps: [] (pure core)
│   │   └── src/
│   │       ├── lib.blood         # Retained tree, slab storage, structural differ
│   │       ├── diff.blood        # Tree diff -> minimal ScenePatch
│   │       ├── focus.blood       # Focus ring, modal trapping, key routing
│   │       └── router.blood      # Backend capability negotiation & dispatch
│   ├── hema_kit/
│   │   ├── package.blood         # caps: [] (pure SDK)
│   │   └── src/
│   │       ├── lib.blood         # hema.View<Msg>, hema.Cmds<Msg>
│   │       ├── layout.blood      # Box, Split, Layer, VList builders
│   │       ├── controls.blood    # Text, Button, Input, CommandPalette
│   │       └── canvas.blood      # Vector path & sparkline/chart helpers
│   ├── hema_fallback/
│   │   ├── package.blood         # depends on pkg/tui, pkg/terminal
│   │   └── src/
│   │       └── lib.blood         # Classic TUI + subcell fallback backend
│   └── hema_host_core/
│       ├── package.blood         # caps: [] (pure client state + motion)
│       └── src/
│           └── lib.blood         # Patch applier, pkg/motion clock, local interaction
└── apps/
    ├── hema_demo/
    │   ├── package.blood
    │   └── src/main.blood        # First runnable counter + split + palette demo
    └── hema_host/
        ├── package.blood         # depends on pkg/ui, pkg/motion, pkg/ui/terminal
        └── src/main.blood        # Native GPU Terminal 2.0 host window
```

---

## Step 3 — Lock First-Party Blood Dependencies

Use `blood pkg add` to inspect exact manifest snippets and lock versions cleanly into `workspace.blood` / `package.blood` (keeping FFI grants isolated to leaf host/fallback packages):

- **Pure packages (`hema_proto`, `hema_kernel`, `hema_kit`, `hema_host_core`)**:
  - `lz4`, `motion`, `verify` (test-only), `ui.tokens` (where available as standalone package), `fuzzy`.
  - **Zero** `allow_ffi: true`, **zero** `std.crypto`/`tls`.
- **Leaf adapters (`hema_fallback`, `hema_host`, `hema_demo`)**:
  - `tui`, `terminal`, `pty`, `vt`, `ui`, `ui.terminal` (with explicit `grants` in `workspace.blood`).

> [!NOTE]
> Confirm exact package export names using `blood map '<pkg>.*' --docs` right after installing Blood (for example checking whether `ui.tokens` is imported via `ui` or as a sub-package in the installed release).

---

## Step 4 — Build the First Verified Slice (`hema_proto` + `hema_kernel`)

Before touching GPU shaders or SSH pipes, land and verify three small, high-leverage modules:

1. **Frame & Patch Codec (`hema_proto/src/frame.blood`, `patch.blood`)**:
   - 8-byte header encode/decode + `lz4` compression flag + hard budget guards (`MAX_FRAME_WIRE_BYTES`, `MAX_DECOMPRESSED_BYTES`).
   - Property-based round-trip & malformed-input fuzzing with `std.Tape`.
2. **Handshake & Multiplexer Proofs (`handshake.blood`, `mux.blood`)**:
   - Pure state machines (`caps: []`) with `pkg/verify` exhaustive checks proving:
     - Clean fallback on `DA1` reply or timeout without emitting binary frames.
     - No `Control`/`Input` starvation when `Pty` exhausts its credit window.
3. **Retained Tree & Structural Differ (`hema_kernel/src/diff.blood`)**:
   - Property test proving `apply(tree_a, diff(tree_a, tree_b)) == tree_b` for arbitrary generated UI trees (creates, updates, moves, removals, style changes).

---

## Step 5 — First Runnable App (`hema_demo` on `hema_fallback`)

Wire `hema_kit` → `hema_kernel` → `hema_fallback` (`pkg/tui` + `pkg/terminal`) and run a minimal interactive app:

```sh
blood check
blood test
blood run hema_demo.main
```

Expected result at the end of this initial scaffold:
- A working Blood workspace with sub-second `blood check`.
- Passing `pkg/verify` proofs and `std.Tape` property tests on the protocol and tree differ.
- A live interactive demo app authored with `hema-kit` running in your terminal via `hema-fallback`, immediately ready for Phase 3 (`hema-host` GPU window) to attach to the exact same `ScenePatch` stream.

---

## Step 6 — Initial Scaffold Status Checklist

- [x] Install Blood toolchain (`0.0.23`) + `clang 18` + `lld` / `wasm-ld`
- [x] Run `git init` and create `workspace.blood` (pinned `toolchain: "0.0.23"`) + `.gitignore`
- [x] Inspect & lock first-party Blood deps (`lz4`, `motion`, `verify`, `tui`, `terminal`, etc.) via `blood pkg lock`
- [x] Scaffold `packages/hema_proto` with LZ4 binary framing, `ScenePatch` codec, handshake & mux state machines, property tests, and exhaustive `pkg/verify` proofs
- [x] Scaffold `packages/hema_kernel`, `packages/hema_kit`, `packages/hema_host_core`, `packages/hema_fallback`, and `apps/hema_demo`
- [x] Run `blood check && blood lint && blood test && blood run hema.demo.main` to confirm green dual-pipeline vertical slice
- [x] Interactive `tui.run` event loop in `hema_fallback` (`runner.blood`) + native GPU `apps/hema_host` on `pkg/ui` (Phase 3)
- [x] CI green on `main` (`.github/workflows/ci.yml` runs `scripts/verify-all.sh`, which now performs `blood pkg fetch` first)
- [ ] Next: the open Phase 4–5 items listed in [03-roadmap.md](03-roadmap.md#status-as-of-2026-12-29)
