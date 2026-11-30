# GlassDB

**A database you can see through.** GlassDB is a Postgres-like relational
database written in Rust, built in phases, with a 3D front end that shows every
internal step as it happens: pages being read and written, tuples landing in
slots, garbage being compacted, checksums catching corruption.

The engine is compiled to WebAssembly and runs inside your browser, so the live
demo needs no server at all.

## Zoom in, one abstraction at a time

The UI is a zoom ladder. You start with one object and click to go deeper;
each level removes one abstraction (Esc or ↑ goes back up):

| Level | What you see |
|---|---|
| **Database** | One box you send commands to |
| **Buffer pool** | Memory frames around a clock face; the clock hand evicts pages; hits, misses, dirty pages and pins |
| **Disk** | The file: a row of 8 KB pages, flashing on every read and write |
| **Page** | Header, slot array growing down, free space, rows growing up |
| **Row** | The slot entry `(offset, len)` pointing at the row's bytes |
| **Bytes** | Every byte in hex; 2-byte numbers stored low byte first |
| **Bits** | One byte as 8 bits with their place values |
| **CPU** | The engine's real steps: registers, ALU, memory. Step through an `insert` and watch `upper − len` become the row's offset, then get split into two bytes and stored |

**Works on phones too.** The card becomes a bottom sheet, the command bar's
suggestions scroll sideways, and the camera backs off to fit portrait screens.
There's no hover on touch screens, so the first tap on a part asks Glim about
it and a second tap opens it.

**Glim**, the little glass block in the bottom-left corner, is your guide.
Point at any part and Glim explains what it is, what it does and why it's
built that way. While commands run, Glim narrates each engine event; at the
CPU level it explains each step. Glim also points: an arm and a glowing line
lead from Glim to the exact 3D part being explained. Click Glim to hide or
show the bubble.

**Slow motion** (🐢, on by default): when you run `insert`, `get`, `delete` or
`verify`, the camera flies to the page and the command replays one engine step
at a time. Markers show `lower`, `upper`, the new row's `offset` and the slot
entry's address; a bracket shows the free space; a ghost shows where the row
will land; a scan line sweeps the page while the checksum is computed; and a
card shows each equation (`offset = upper − len = 7824 − 11 = 7813`) with every
value computed so far. The page itself only changes when the engine's own
events are reached. Space pauses, ← → step.

Sounds are synthesized live with the Web Audio API (no audio files): zooming,
page reads and writes, inserts, deletes, the checksum alarm, each CPU step, and
Glim's voice. The 🔊 button at the top mutes them.

The CPU level shows primitive operations recorded by the Rust code as it runs
(`crates/engine/src/trace.rs`), including CRC32 rounds from the engine's own
checksum implementation. Tracing is on for single-row commands (`insert`, `get`,
`delete`, `verify`) and off for bulk ones like `fill`.

**▶ Live demo: https://hamzafa1d1.github.io/glassdb/**

> **Status:** Phase 2 of 12 (buffer pool). See the [roadmap](docs/PLAN.md).

## How it works

```
┌──────────────────────────── browser ────────────────────────────┐
│                                                                  │
│  React Three Fiber scene  ◀── events ──  Web Worker              │
│  console · timeline ·                    ┌────────────────────┐  │
│  inspector               ── commands ──▶ │ glassdb-engine     │  │
│                                          │ (Rust → WASM)      │  │
│                                          └─────────┬──────────┘  │
│                                                    │ 8 KB pages   │
│                                          OPFS file (persistent)  │
└──────────────────────────────────────────────────────────────────┘
```

* **`crates/engine`**: the database. Pure Rust, with no OS, network or browser
  code. Storage comes in through the `Storage` trait, and every internal step
  is recorded as an `Event`. Pages go through a buffer pool (`buffer.rs`):
  frames, pins, dirty write-back and clock eviction.
* **`crates/wasm`**: `wasm-bindgen` bindings plus an Origin Private File
  System (OPFS) storage backend, so data survives page reloads.
* **`crates/cli`**: a native shell over the same engine, backed by a real
  file. `--events` prints the event stream; `--json` records fixtures for the
  web tests.
* **`web/`**: Vite + React + React Three Fiber + Zustand. The engine runs in a
  Web Worker so heavy commands never freeze the scene.

The front end only draws what the engine reports. After each command it
compares its picture against a snapshot read straight from storage and flags
any drift, so the visualization is also a test of itself.

## Run it locally

Prerequisites: Rust (stable), Node 22+, and wasm-pack.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack

cd web
npm install
npm run dev        # builds the engine to WASM, then starts Vite
```

Open the printed URL and try the guided tour, or type commands:

```
insert hello          store a tuple
fill 400              insert sample rows (page 0 fills up, page 1 appears)
delete 0 3            mark a tuple dead; its bytes stay as garbage
compact 0             slide live tuples together, reclaim the garbage
corrupt 0             flip a byte on disk behind the engine's back
verify 0              ...and watch the CRC32 checksum catch it
pages                 list pages
pool 2                shrink the buffer pool to 2 frames (pool alone shows it)
scan                  read every page through the pool (run it twice: hits!)
flush                 write every dirty page to disk
help                  everything else
```

Click a page, then a row, then a byte, then "CPU: the step that wrote this byte".

Native shell:

```sh
cargo run -p glassdb-cli -- my.db --events
```

## Tests

```sh
cargo test --workspace                                   # engine
cargo clippy --workspace --all-targets -- -D warnings
cd web && npm test                                        # UI model replays real engine output
```

## Deploy (free, GitHub Pages)

1. Push this repo to GitHub.
2. In the repo, go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Every push to `main` runs `.github/workflows/deploy.yml`, which builds the
   engine to WASM and the front end, then publishes `web/dist`.

The site uses relative paths, so it works under `https://<you>.github.io/<repo>/`
with no extra configuration. It runs single-threaded, so it doesn't need the
COOP/COEP headers GitHub Pages can't set.

## License

MIT
