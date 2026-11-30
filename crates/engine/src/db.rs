//! The database facade and its small command language.
//!
//! Every front end (browser, CLI, later the Postgres wire protocol) sends text
//! commands to [`Database::execute`] and gets back a [`Response`] holding the
//! result **and** every event the command caused.
//!
//! Phase 1 commands work directly on pages. SQL arrives in Phase 5.

use serde::Serialize;

use crate::buffer::{BufferPool, DEFAULT_FRAMES};
use crate::error::{Error, Result};
use crate::events::{preview, Event, Logged};
use crate::page::{PageId, MAX_TUPLE_SIZE, PAGE_SIZE};
use crate::snapshot::{self, DbSnapshot, PageDetail};
use crate::storage::Storage;

pub const HELP: &str = "\
Phase 1 commands (pages and disk)
  insert <text>          store a tuple in the last page (a new page if it is full)
  insert @<page> <text>  store a tuple in a specific page
  fill <n>               insert n sample rows
  get <page> <slot>      read a tuple
  delete <page> <slot>   mark a tuple dead (its bytes stay until compaction)
  compact <page>         slide live tuples together and reclaim garbage
  newpage                allocate an empty page
  verify <page>          read a page from disk (bypassing the pool) and check its checksum
  corrupt <page> [byte]  flip a byte on disk behind the checksum's back
  pages                  list pages
  pool [n]               show the buffer pool, or resize it to n frames
  flush                  write every dirty page to disk
  scan                   read every page through the buffer pool
  reset                  delete everything
  help                   show this help";

/// The result of a command, for display.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind")]
pub enum Output {
    None,
    Message {
        text: String,
    },
    Inserted {
        page_id: PageId,
        slot: u16,
        offset: u16,
        len: u16,
    },
    Tuple {
        page_id: PageId,
        slot: u16,
        text: String,
        len: usize,
    },
    Deleted {
        page_id: PageId,
        slot: u16,
        garbage_bytes: u16,
    },
    Compacted {
        page_id: PageId,
        moved: usize,
        reclaimed: u16,
    },
    Verified {
        page_id: PageId,
        checksum: u32,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct Response {
    pub command: String,
    pub ok: bool,
    pub output: Output,
    pub error: Option<String>,
    pub events: Vec<Logged>,
}

pub struct Database<S: Storage> {
    pool: BufferPool<S>,
    /// Page touched by the running command, so its trace can be flushed on error.
    last_page: Option<PageId>,
}

impl<S: Storage> Database<S> {
    pub fn new(storage: S) -> Self {
        Database {
            pool: BufferPool::new(storage, DEFAULT_FRAMES),
            last_page: None,
        }
    }

    /// Runs one text command.
    pub fn execute(&mut self, line: &str) -> Response {
        let command = line.trim().to_string();
        self.pool.disk.events.emit(Event::CommandStarted {
            command: command.clone(),
        });
        // CPU-level tracing only for single-row commands (see `trace`).
        let word = split_word(&command).0.to_ascii_lowercase();
        let traced = matches!(
            word.as_str(),
            "insert" | "ins" | "get" | "delete" | "del" | "verify"
        );
        self.pool.disk.tracer.set_enabled(traced);
        let result = self.dispatch(&command);
        self.pool.unpin_all();
        if let Some(id) = self.last_page {
            self.pool.disk.flush_ops(id); // ops recorded before an error
        }
        self.pool.disk.tracer.set_enabled(false);
        self.last_page = None;
        let ok = result.is_ok();
        self.pool.disk.events.emit(Event::CommandFinished { ok });
        let (output, error) = match result {
            Ok(out) => (out, None),
            Err(e) => (Output::None, Some(e.to_string())),
        };
        Response {
            command,
            ok,
            output,
            error,
            events: self.pool.disk.events.drain(),
        }
    }

    fn dispatch(&mut self, line: &str) -> Result<Output> {
        let (cmd, rest) = split_word(line);
        match cmd.to_ascii_lowercase().as_str() {
            "" => Ok(Output::None),
            "help" | "?" => Ok(Output::Message { text: HELP.into() }),
            "insert" | "ins" => {
                let (target, text) = match rest.strip_prefix('@') {
                    Some(after) => {
                        let (n, text) = split_word(after);
                        (Some(parse_num::<PageId>(n, "page")?), text)
                    }
                    None => (None, rest),
                };
                let text = unquote(text);
                if text.is_empty() {
                    return Err(Error::Parse("usage: insert [@<page>] <text>".into()));
                }
                self.insert(target, text.as_bytes())
            }
            "fill" => {
                let n: usize = parse_num(rest, "count")?;
                if n == 0 || n > 2000 {
                    return Err(Error::Parse("fill takes a count between 1 and 2000".into()));
                }
                let start = self.count_live()?;
                let mut last = Output::None;
                for i in 0..n {
                    let row = format!(
                        "row-{:04} {}",
                        start + i,
                        SAMPLE[(start + i) % SAMPLE.len()]
                    );
                    last = self.insert(None, row.as_bytes())?;
                }
                if let Output::Inserted { page_id, .. } = last {
                    Ok(Output::Message {
                        text: format!("inserted {n} rows (last on page {page_id})"),
                    })
                } else {
                    Ok(last)
                }
            }
            "get" => {
                let (page_id, slot) = page_and_slot(rest)?;
                let page = self.pool.fetch(page_id)?;
                self.last_page = Some(page_id);
                let bytes = page.get_traced(slot, &mut self.pool.disk.tracer)?;
                self.pool.disk.flush_ops(page_id);
                Ok(Output::Tuple {
                    page_id,
                    slot,
                    text: String::from_utf8_lossy(bytes).into_owned(),
                    len: bytes.len(),
                })
            }
            "delete" | "del" => {
                let (page_id, slot) = page_and_slot(rest)?;
                let mut page = self.pool.fetch(page_id)?;
                self.last_page = Some(page_id);
                let old = page.delete_traced(slot, &mut self.pool.disk.tracer)?;
                self.pool.disk.flush_ops(page_id);
                self.pool.disk.events.emit(Event::TupleDeleted {
                    page_id,
                    slot,
                    offset: old.offset,
                    len: old.len,
                });
                self.pool.write(&page)?;
                Ok(Output::Deleted {
                    page_id,
                    slot,
                    garbage_bytes: old.len,
                })
            }
            "compact" | "vacuum" => {
                let page_id = parse_num(rest, "page")?;
                let mut page = self.pool.fetch(page_id)?;
                let before = page.free_space();
                let moves = page.compact();
                for m in &moves {
                    self.pool.disk.events.emit(Event::TupleMoved {
                        page_id,
                        slot: m.slot,
                        from: m.from,
                        to: m.to,
                        len: m.len,
                    });
                }
                let reclaimed = (page.free_space() - before) as u16;
                self.pool
                    .disk
                    .events
                    .emit(Event::PageCompacted { page_id, reclaimed });
                self.emit_header(&page);
                self.pool.write(&page)?;
                Ok(Output::Compacted {
                    page_id,
                    moved: moves.len(),
                    reclaimed,
                })
            }
            "newpage" => {
                let page = self.pool.allocate()?;
                Ok(Output::Message {
                    text: format!("allocated page {}", page.id()),
                })
            }
            "verify" => {
                let page_id = parse_num(rest, "page")?;
                // Checks the copy on disk, not the cached one.
                let page = self.pool.disk.read(page_id)?;
                Ok(Output::Verified {
                    page_id,
                    checksum: page.stored_checksum(),
                })
            }
            "corrupt" => {
                let (p, b) = split_word(rest);
                let page_id = parse_num(p, "page")?;
                let byte = if b.is_empty() {
                    PAGE_SIZE as u16 - 1
                } else {
                    parse_num(b, "byte")?
                };
                self.pool.disk.corrupt(page_id, byte)?;
                Ok(Output::Message {
                    text: format!(
                        "flipped bits in byte {byte} of page {page_id}; run `verify {page_id}`"
                    ),
                })
            }
            "pages" => {
                let snap = self.snapshot()?;
                let mut text = format!("{} page(s) on {}\n", snap.pages.len(), snap.storage);
                for p in &snap.pages {
                    text.push_str(&format!(
                        "  page {:>3}: {:>3} live / {:>3} slots, {:>4} B free{}\n",
                        p.page_id,
                        p.live_tuples,
                        p.slot_count,
                        p.free_space,
                        if p.checksum_ok { "" } else { "  CORRUPT" }
                    ));
                }
                Ok(Output::Message {
                    text: text.trim_end().into(),
                })
            }
            "pool" => {
                if !rest.is_empty() {
                    self.pool.resize(parse_num(rest, "frame count")?)?;
                }
                let v = self.pool.view();
                let mut text = format!(
                    "buffer pool: {} frames, clock hand at frame {}\n",
                    v.frames.len(),
                    v.hand
                );
                for f in &v.frames {
                    text.push_str(&match f.page_id {
                        Some(p) => format!(
                            "  frame {:>2}: page {:>3}{}{}{}\n",
                            f.frame,
                            p,
                            if f.dirty { "  dirty" } else { "" },
                            if f.ref_bit { "  ref" } else { "" },
                            if f.pins > 0 {
                                format!("  pinned×{}", f.pins)
                            } else {
                                String::new()
                            }
                        ),
                        None => format!("  frame {:>2}: empty\n", f.frame),
                    });
                }
                let st = v.stats;
                let total = st.hits + st.misses;
                text.push_str(&format!(
                    "hits {} · misses {} · hit rate {}% · evictions {} · disk writes {} (changes kept in memory: {})",
                    st.hits,
                    st.misses,
                    (st.hits * 100).checked_div(total).unwrap_or(0),
                    st.evictions,
                    st.writes,
                    st.writes_deferred
                ));
                Ok(Output::Message { text })
            }
            "flush" | "checkpoint" => {
                let n = self.pool.flush_all()?;
                Ok(Output::Message {
                    text: format!("wrote {n} dirty page(s) to disk"),
                })
            }
            "scan" => {
                let n = self.pool.disk.num_pages()?;
                let (mut rows, mut hits) = (0usize, 0u64);
                let before = self.pool.view().stats;
                for id in 0..n {
                    let page = self.pool.fetch(id)?;
                    rows += page.slots().filter(|s| s.live).count();
                    self.pool.unpin(id);
                }
                let after = self.pool.view().stats;
                hits += after.hits - before.hits;
                Ok(Output::Message {
                    text: format!(
                        "scanned {n} page(s), {rows} live row(s): {hits} from memory, {} from disk",
                        after.misses - before.misses
                    ),
                })
            }
            "reset" => {
                self.pool.clear();
                self.pool.disk.reset()?;
                Ok(Output::Message {
                    text: "all pages deleted".into(),
                })
            }
            other => Err(Error::Parse(format!(
                "unknown command `{other}` (try `help`)"
            ))),
        }
    }

    fn insert(&mut self, target: Option<PageId>, tuple: &[u8]) -> Result<Output> {
        if tuple.len() > MAX_TUPLE_SIZE {
            return Err(Error::TupleTooLarge {
                len: tuple.len(),
                max: MAX_TUPLE_SIZE,
            });
        }
        let num_pages = self.pool.disk.num_pages()?;
        let mut page = match target {
            Some(id) => self.pool.fetch(id)?,
            None if num_pages == 0 => self.pool.allocate()?,
            None => {
                let last = self.pool.fetch(num_pages - 1)?;
                let needed = last.space_needed(tuple.len());
                if needed <= last.free_space() {
                    last
                } else {
                    self.pool.disk.events.emit(Event::PageFull {
                        page_id: last.id(),
                        needed: needed as u16,
                        free: last.free_space() as u16,
                    });
                    self.pool.unpin(last.id());
                    self.pool.allocate()?
                }
            }
        };
        let page_id = page.id();
        self.last_page = Some(page_id);
        let info = page.insert_traced(tuple, &mut self.pool.disk.tracer);
        self.pool.disk.flush_ops(page_id);
        let info = info.inspect_err(|e| {
            if let Error::PageFull { needed, free, .. } = e {
                self.pool.disk.events.emit(Event::PageFull {
                    page_id,
                    needed: *needed as u16,
                    free: *free as u16,
                });
            }
        })?;
        self.pool.disk.events.emit(Event::SlotAllocated {
            page_id,
            slot: info.slot,
            reused: info.reused_slot,
        });
        self.pool.disk.events.emit(Event::TupleWritten {
            page_id,
            slot: info.slot,
            offset: info.offset,
            len: info.len,
            preview: preview(tuple),
        });
        self.emit_header(&page);
        self.pool.write(&page)?;
        Ok(Output::Inserted {
            page_id,
            slot: info.slot,
            offset: info.offset,
            len: info.len,
        })
    }

    fn emit_header(&mut self, page: &crate::page::Page) {
        self.pool.disk.events.emit(Event::HeaderUpdated {
            page_id: page.id(),
            lower: page.lower(),
            upper: page.upper(),
            free_space: page.free_space() as u16,
        });
    }

    fn count_live(&mut self) -> Result<usize> {
        Ok(self
            .snapshot()?
            .pages
            .iter()
            .map(|p| p.live_tuples as usize)
            .sum())
    }

    /// State of every page, straight from storage, without emitting events.
    pub fn snapshot(&mut self) -> Result<DbSnapshot> {
        let n = self.pool.disk.num_pages()?;
        let mut pages = Vec::with_capacity(n as usize);
        for id in 0..n {
            // The buffer pool's copy is the current one; the disk copy may be older.
            if let Some((bytes, _, dirty)) = self.pool.cached(id) {
                let mut s = snapshot::summarize(id, bytes);
                s.checksum_ok |= dirty; // recomputed when it's written
                pages.push(s);
                continue;
            }
            let raw = self.pool.disk.read_raw(id)?;
            pages.push(snapshot::summarize(id, &raw));
        }
        Ok(DbSnapshot {
            storage: self.pool.disk.storage_kind(),
            page_size: PAGE_SIZE,
            pages,
            pool: self.pool.view(),
        })
    }

    /// Full detail of one page (including its raw bytes), without emitting events.
    pub fn inspect(&mut self, page_id: PageId) -> Result<PageDetail> {
        if let Some((bytes, frame, dirty)) = self.pool.cached(page_id) {
            let mut d = snapshot::detail(page_id, bytes);
            d.frame = Some(frame);
            d.dirty = dirty;
            d.summary.checksum_ok |= dirty;
            return Ok(d);
        }
        let raw = self.pool.disk.read_raw(page_id)?;
        Ok(snapshot::detail(page_id, &raw))
    }

    /// Writes every dirty page to disk without recording a command (used when the browser tab closes).
    pub fn flush_quietly(&mut self) -> Result<()> {
        self.pool.flush_all()?;
        self.pool.disk.events.drain();
        self.pool.disk.sync()
    }

    pub fn sync(&mut self) -> Result<()> {
        self.pool.disk.sync()
    }
}

const SAMPLE: [&str; 8] = [
    "alice@example.com",
    "bob",
    "carol likes rust",
    "dave",
    "eve was here",
    "frank",
    "grace hopper",
    "heidi",
];

fn split_word(s: &str) -> (&str, &str) {
    let s = s.trim_start();
    match s.find(char::is_whitespace) {
        Some(i) => (&s[..i], s[i..].trim()),
        None => (s, ""),
    }
}

fn unquote(s: &str) -> &str {
    let s = s.trim();
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn parse_num<T: std::str::FromStr>(s: &str, what: &str) -> Result<T> {
    let s = s.trim();
    if s.is_empty() {
        return Err(Error::Parse(format!("missing {what} number")));
    }
    s.parse()
        .map_err(|_| Error::Parse(format!("`{s}` is not a valid {what} number")))
}

fn page_and_slot(rest: &str) -> Result<(PageId, u16)> {
    let (p, s) = split_word(rest);
    Ok((parse_num(p, "page")?, parse_num(s, "slot")?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::MemStorage;

    fn db() -> Database<MemStorage> {
        Database::new(MemStorage::new())
    }

    #[test]
    fn insert_get_delete() {
        let mut db = db();
        let r = db.execute("insert hello world");
        assert!(r.ok, "{:?}", r.error);
        assert!(matches!(
            r.output,
            Output::Inserted {
                page_id: 0,
                slot: 0,
                ..
            }
        ));

        let r = db.execute("get 0 0");
        match r.output {
            Output::Tuple { text, .. } => assert_eq!(text, "hello world"),
            o => panic!("unexpected {o:?}"),
        }
        assert!(db.execute("delete 0 0").ok);
        let r = db.execute("get 0 0");
        assert!(!r.ok);
        assert!(r.error.unwrap().contains("deleted"));
    }

    #[test]
    fn events_bracket_every_command() {
        let mut db = db();
        let r = db.execute("insert abc");
        let first = &r.events.first().unwrap().event;
        let last = &r.events.last().unwrap().event;
        assert!(matches!(first, Event::CommandStarted { .. }));
        assert_eq!(last, &Event::CommandFinished { ok: true });
        // Sequence numbers keep increasing across commands.
        let r2 = db.execute("insert def");
        assert!(r2.events[0].seq > r.events.last().unwrap().seq);
    }

    #[test]
    fn full_page_spills_to_a_new_one() {
        let mut db = db();
        let r = db.execute("fill 600");
        assert!(r.ok, "{:?}", r.error);
        let snap = db.snapshot().unwrap();
        assert!(snap.pages.len() >= 2);
        let total: u16 = snap.pages.iter().map(|p| p.live_tuples).sum();
        assert_eq!(total, 600);
        assert!(r
            .events
            .iter()
            .any(|l| matches!(l.event, Event::PageFull { .. })));
    }

    #[test]
    fn compact_reclaims_space() {
        let mut db = db();
        db.execute("fill 10");
        db.execute("delete 0 3");
        db.execute("delete 0 7");
        let before = db.snapshot().unwrap().pages[0].free_space;
        let r = db.execute("compact 0");
        match r.output {
            Output::Compacted { reclaimed, .. } => assert!(reclaimed > 0),
            o => panic!("unexpected {o:?}"),
        }
        let after = &db.snapshot().unwrap().pages[0];
        assert!(after.free_space > before);
        assert!(after.dead_regions.is_empty());
    }

    #[test]
    fn corrupt_then_verify_fails() {
        let mut db = db();
        db.execute("insert keep me safe");
        assert!(db.execute("corrupt 0").ok);
        let r = db.execute("verify 0");
        assert!(!r.ok);
        assert!(r.error.unwrap().contains("checksum"));
        // The buffer pool still holds the good (dirty) copy, and flushing it
        // overwrites the damaged copy on disk.
        assert!(db.snapshot().unwrap().pages[0].checksum_ok);
        assert!(db.execute("flush").ok);
        assert!(db.execute("verify 0").ok);
    }

    #[test]
    fn corruption_of_a_clean_cached_page_shows_up_after_eviction() {
        let mut db = db();
        db.execute("insert keep me safe");
        db.execute("flush");
        assert!(db.execute("corrupt 0").ok);
        // Still served from memory: the damage isn't noticed yet.
        assert!(db.execute("get 0 0").ok);
        // Dropping the clean page and reading it again catches it.
        assert!(db.execute("pool 2").ok);
        let r = db.execute("get 0 0");
        assert!(!r.ok, "{:?}", r.output);
        assert!(r.error.unwrap().contains("checksum"));
        assert!(!db.snapshot().unwrap().pages[0].checksum_ok);
    }

    #[test]
    fn insert_into_specific_page_and_errors() {
        let mut db = db();
        db.execute("newpage");
        db.execute("newpage");
        let r = db.execute("insert @1 'quoted text'");
        assert!(matches!(r.output, Output::Inserted { page_id: 1, .. }));
        assert_eq!(
            db.inspect(1).unwrap().summary.slots[0].preview,
            "quoted text"
        );
        assert!(!db.execute("insert @9 nope").ok);
        assert!(!db.execute("frobnicate").ok);
        assert!(!db.execute("get x y").ok);
    }

    #[test]
    fn snapshot_emits_no_events() {
        let mut db = db();
        db.execute("fill 5");
        db.snapshot().unwrap();
        db.inspect(0).unwrap();
        let r = db.execute("help");
        // Only the bracket events from `help` itself.
        assert_eq!(r.events.len(), 2);
    }

    #[test]
    fn response_serializes_to_json() {
        let mut db = db();
        let r = db.execute("insert json");
        let json = serde_json::to_string(&r).unwrap();
        assert!(json.contains("\"type\":\"TupleWritten\""));
        assert!(json.contains("\"kind\":\"Inserted\""));
    }
}

#[cfg(test)]
mod trace_tests {
    use super::*;
    use crate::storage::MemStorage;
    use crate::trace::MicroOp;

    fn ops(r: &Response) -> Vec<MicroOp> {
        r.events
            .iter()
            .filter_map(|l| match &l.event {
                Event::Cpu { op, .. } => Some(op.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn insert_trace_matches_what_happened() {
        let mut db = Database::new(MemStorage::new());
        db.execute("insert first");
        let r = db.execute("insert hello");
        let Output::Inserted { offset, slot, .. } = r.output else {
            panic!("{:?}", r.output)
        };
        let ops = ops(&r);
        assert!(ops.iter().any(|o| matches!(o,
            MicroOp::Copy { dst, bytes, .. } if *dst == offset && bytes == b"hello")));
        let slot_store = format!("slot[{slot}].offset");
        assert!(ops.iter().any(|o| matches!(o,
            MicroOp::Store { what, value, bytes, .. }
                if *what == slot_store && *value == offset as u64 && *bytes == offset.to_le_bytes())));
        // The page was already in the buffer pool and the change stays in
        // memory, so no checksum work at all.
        let crc_runs = |ops: &[MicroOp]| {
            ops.iter()
                .filter(|o| matches!(o, MicroOp::Repeat { .. }))
                .count()
        };
        assert_eq!(crc_runs(&ops), 0);
        // After emptying the pool, the page is read from disk and verified once.
        db.execute("pool 4");
        assert_eq!(crc_runs(&self::ops(&db.execute("insert again"))), 1);
    }

    #[test]
    fn get_and_delete_are_traced_but_fill_is_not() {
        let mut db = Database::new(MemStorage::new());
        assert!(ops(&db.execute("fill 50")).is_empty());
        let r = db.execute("get 0 3");
        assert!(ops(&r)
            .iter()
            .any(|o| matches!(o, MicroOp::ReadBytes { len, .. } if *len > 0)));
        let r = db.execute("delete 0 3");
        assert!(ops(&r).iter().any(
            |o| matches!(o, MicroOp::Store { what, value: 0, .. } if what == "slot[3].len = 0")
        ));
        // A failing command still shows the steps that led to the failure.
        let r = db.execute("get 0 3");
        assert!(!r.ok);
        assert!(ops(&r).iter().any(
            |o| matches!(o, MicroOp::Branch { test, taken: false, .. } if test == "len != 0")
        ));
    }
}

/// Random commands against tiny buffer pools, checked against a plain model.
#[cfg(test)]
mod pool_model_tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::storage::MemStorage;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self, n: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % n
        }
    }

    #[test]
    fn random_workload_matches_model_for_every_pool_size() {
        for frames in 1..=4 {
            let mut db = Database::new(MemStorage::new());
            assert!(db.execute(&format!("pool {frames}")).ok);
            let mut model: BTreeMap<(u32, u16), String> = BTreeMap::new();
            let mut rng = Rng(0x9E37_79B9_7F4A_7C15 ^ frames as u64);
            for i in 0..1500 {
                let roll = rng.next(100);
                let r = if roll < 55 {
                    let text = format!("v{i}-{}", "x".repeat(rng.next(120) as usize));
                    let r = db.execute(&format!("insert {text}"));
                    if let Output::Inserted { page_id, slot, .. } = r.output {
                        model.insert((page_id, slot), text);
                    }
                    r
                } else if roll < 75 && !model.is_empty() {
                    let k = *model
                        .keys()
                        .nth(rng.next(model.len() as u64) as usize)
                        .unwrap();
                    let r = db.execute(&format!("get {} {}", k.0, k.1));
                    match &r.output {
                        Output::Tuple { text, .. } => assert_eq!(text, &model[&k]),
                        o => panic!("get {k:?} gave {o:?}: {:?}", r.error),
                    }
                    r
                } else if roll < 87 && !model.is_empty() {
                    let k = *model
                        .keys()
                        .nth(rng.next(model.len() as u64) as usize)
                        .unwrap();
                    model.remove(&k);
                    db.execute(&format!("delete {} {}", k.0, k.1))
                } else if roll < 92 {
                    let n = db.snapshot().unwrap().pages.len() as u64;
                    db.execute(&format!("compact {}", rng.next(n.max(1))))
                } else if roll < 95 {
                    db.execute("flush")
                } else if roll < 98 {
                    db.execute("scan")
                } else {
                    db.execute(&format!("pool {}", 1 + rng.next(4)))
                };
                assert!(
                    r.ok || r.error.as_deref().unwrap_or("").contains("does not exist"),
                    "{} failed: {:?}",
                    r.command,
                    r.error
                );
                let snap = db.snapshot().unwrap();
                assert!(
                    snap.pool.frames.iter().all(|f| f.pins == 0),
                    "pin leaked after {}",
                    r.command
                );
                let live: usize = snap.pages.iter().map(|p| p.live_tuples as usize).sum();
                assert_eq!(live, model.len(), "after {}", r.command);
            }
            // Everything survives being written out and read back through an empty pool.
            assert!(db.execute("pool 2").ok);
            for ((p, s), text) in &model {
                match db.execute(&format!("get {p} {s}")).output {
                    Output::Tuple { text: t, .. } => assert_eq!(&t, text),
                    o => panic!("{o:?}"),
                }
            }
        }
    }
}
