# GlassDB

**A database you can see through.** GlassDB is a Postgres-like relational
database written in Rust, built in phases, with a 3D front end that shows every
internal step as it happens: pages being read and written, tuples landing in
slots, garbage being compacted, checksums catching corruption.

The engine is compiled to WebAssembly and runs inside your browser, so the live
demo needs no server at all.

**▶ Live demo: https://hamzafa1d1.github.io/glassdb/**

> **Status:** Phase 1 of 12 (pages and disk). See the [roadmap](docs/PLAN.md).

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
  is recorded as an `Event`.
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
help                  everything else
```

Click any page to inspect its header, slot array and raw bytes.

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
