# GlassDB roadmap

A Postgres-like relational database written in Rust, with a 3D front end that
shows every internal step. Each phase ships a backend piece **and** its 3D
scene, and ends with something that runs and is tested.

**Ground rule:** the UI never fakes anything. Every animation is driven by an
event the engine emitted, so the visualization doubles as a debugger.

**Runtime:** the engine is a pure Rust library (no OS, network or browser
code). It compiles to WebAssembly and runs in a Web Worker with OPFS storage
(free hosting on GitHub Pages), and to a native binary for the CLI and, later,
the Postgres wire protocol server.

| | Phase | Engine | 3D scene | Try it |
|---|---|---|---|---|
| ✅ | 0. Foundations | Workspace, event log, inspect API, `Storage` trait | Engine core, disk platform, time controls (play / pause / step / skip / speed), event log, inspector | — |
| ✅ | 1. Pages & disk | 8 KB slotted pages, CRC32 checksums, file / memory / OPFS storage | Each page is a glass box: header on top, slots growing down, tuples growing up, garbage in dark red; 8 KB packets fly on every read and write | `insert`, `delete` then `compact`, `corrupt` then `verify`, click a page for raw bytes |
| ✅ | 2. Buffer pool | Frames, page table, pin / unpin, dirty write-back, clock eviction with reference bits, hit/miss stats | Frames around a clock face with the hand sweeping; reference bits, pins and dirty pages; pages fly between disk and frames | `scan` twice, then `pool 2` and `scan` again; `insert` then `flush` |
| ⬜ | 3. Heap tables | Typed row encoding (`INT`, `TEXT`, `BOOL`), row ids | A table is a shelf of pages; a row expands into its encoded bytes | Click a row to see how each column is stored |
| ⬜ | 4. Catalog | System tables describing tables and columns | Control room holding the catalog | `CREATE TABLE` and watch catalog rows appear |
| ⬜ | 5. SQL parser | `sqlparser` crate first, own parser later | Tokens assemble into a 3D syntax tree | Make a typo and see where parsing fails |
| ⬜ | 6. Executor | Iterator operators: SeqScan, Filter, Project, Sort, Limit, NestedLoopJoin | Operator tower, rows rise as cubes, Filter drops some | Step a JOIN row by row |
| ⬜ | 7. B-tree index | Insert, search, split, range scan, IndexScan | 3D tree; nodes fill and split, keys push up | Insert 1..100 in order vs random, compare shapes |
| ⬜ | 8. Planner | Cost model, index vs seq scan, `EXPLAIN` | Competing plans side by side with costs | Add / drop an index and watch the plan flip |
| ⬜ | 9. WAL & recovery | Log before pages, redo on restart, checkpoints | Log conveyor belt in front of the pages | Hit CRASH mid-transaction, watch redo |
| ⬜ | 10. Transactions & MVCC | `xmin` / `xmax` row versions, snapshots, `VACUUM` | Two user stations, stacked row versions | Update in one transaction, read old version in the other |
| ⬜ | 11. Wire protocol | `pgwire` server (native build) | Network gate, packets arriving | Connect real `psql` |
| ⬜ | 12. Tours & publish | Scripted walkthroughs | "Life of a SELECT", "Life of a crash" | Demo video, one post per phase |

## UI: the zoom ladder

Every phase plugs into the same ladder: Database → Disk → Page → Row → Bytes →
Bits → CPU. Each level shows only its own controls; deeper levels remove one
abstraction at a time. New phases add rungs (for example Buffer pool between
Database and Disk in phase 2, Index next to Page in phase 7) and new traced
operations at the CPU level.

## Phase 2 notes

* Every page access goes through `BufferPool::fetch`, which pins the page for
  the rest of the command. Changes go back with `BufferPool::write`, which only
  marks the frame dirty. Nothing is written to disk until the page is evicted,
  `flush` runs, the pool is resized, or the browser tab is hidden.
* Clock eviction: the hand skips pinned frames, clears set reference bits
  (second chance) and evicts the first unpinned frame whose bit is clear.
* `verify` reads the disk copy directly, bypassing the pool, so you can see
  that a flushed dirty page overwrites damage, and that damage to a clean cached
  page only shows up after it's evicted and read again.
* Without a write-ahead log, unflushed changes are lost in a crash. Phase 9
  fixes that.
* The UI rebuilds the pool from events and checks it against the engine after
  every command, like the pages.

## Phase 1 notes

* Page layout (24-byte header): page id, LSN (unused until Phase 9), CRC32
  checksum, `lower`, `upper`, flags, format version. Slot entries are 4 bytes,
  `(offset: u16, len: u16)`; a zeroed entry is a dead slot that the next insert
  can reuse.
* A deleted tuple's bytes stay on the page as garbage until `compact`, which
  slides live tuples toward the end of the page. Slot numbers never change, so
  `(page, slot)` row addresses stay valid. That is the same trick PostgreSQL uses.
* There is no cache yet, so every insert reads and writes a whole 8 KB page.
  Watching that is the motivation for Phase 2.
