//! The database facade and its small command language.
//!
//! Every front end (browser, CLI, later the Postgres wire protocol) sends text
//! commands to [`Database::execute`] and gets back a [`Response`] holding the
//! result **and** every event the command caused.
//!
//! Phase 1 commands work directly on pages. SQL arrives in Phase 5.

use serde::Serialize;

use crate::disk::DiskManager;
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
  verify <page>          read a page and check its checksum
  corrupt <page> [byte]  flip a byte on disk behind the checksum's back
  pages                  list pages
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
    disk: DiskManager<S>,
    /// Page touched by the running command, so its trace can be flushed on error.
    last_page: Option<PageId>,
}

impl<S: Storage> Database<S> {
    pub fn new(storage: S) -> Self {
        Database {
            disk: DiskManager::new(storage),
            last_page: None,
        }
    }

    /// Runs one text command.
    pub fn execute(&mut self, line: &str) -> Response {
        let command = line.trim().to_string();
        self.disk.events.emit(Event::CommandStarted {
            command: command.clone(),
        });
        // CPU-level tracing only for single-row commands (see `trace`).
        let word = split_word(&command).0.to_ascii_lowercase();
        let traced = matches!(
            word.as_str(),
            "insert" | "ins" | "get" | "delete" | "del" | "verify"
        );
        self.disk.tracer.set_enabled(traced);
        let result = self.dispatch(&command);
        if let Some(id) = self.last_page {
            self.disk.flush_ops(id); // ops recorded before an error
        }
        self.disk.tracer.set_enabled(false);
        self.last_page = None;
        let ok = result.is_ok();
        self.disk.events.emit(Event::CommandFinished { ok });
        let (output, error) = match result {
            Ok(out) => (out, None),
            Err(e) => (Output::None, Some(e.to_string())),
        };
        Response {
            command,
            ok,
            output,
            error,
            events: self.disk.events.drain(),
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
                let page = self.disk.read(page_id)?;
                self.last_page = Some(page_id);
                let bytes = page.get_traced(slot, &mut self.disk.tracer)?;
                self.disk.flush_ops(page_id);
                Ok(Output::Tuple {
                    page_id,
                    slot,
                    text: String::from_utf8_lossy(bytes).into_owned(),
                    len: bytes.len(),
                })
            }
            "delete" | "del" => {
                let (page_id, slot) = page_and_slot(rest)?;
                let mut page = self.disk.read(page_id)?;
                self.last_page = Some(page_id);
                let old = page.delete_traced(slot, &mut self.disk.tracer)?;
                self.disk.flush_ops(page_id);
                self.disk.events.emit(Event::TupleDeleted {
                    page_id,
                    slot,
                    offset: old.offset,
                    len: old.len,
                });
                self.disk.write(&mut page)?;
                Ok(Output::Deleted {
                    page_id,
                    slot,
                    garbage_bytes: old.len,
                })
            }
            "compact" | "vacuum" => {
                let page_id = parse_num(rest, "page")?;
                let mut page = self.disk.read(page_id)?;
                let before = page.free_space();
                let moves = page.compact();
                for m in &moves {
                    self.disk.events.emit(Event::TupleMoved {
                        page_id,
                        slot: m.slot,
                        from: m.from,
                        to: m.to,
                        len: m.len,
                    });
                }
                let reclaimed = (page.free_space() - before) as u16;
                self.disk
                    .events
                    .emit(Event::PageCompacted { page_id, reclaimed });
                self.emit_header(&page);
                self.disk.write(&mut page)?;
                Ok(Output::Compacted {
                    page_id,
                    moved: moves.len(),
                    reclaimed,
                })
            }
            "newpage" => {
                let page = self.disk.allocate()?;
                Ok(Output::Message {
                    text: format!("allocated page {}", page.id()),
                })
            }
            "verify" => {
                let page_id = parse_num(rest, "page")?;
                let page = self.disk.read(page_id)?;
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
                self.disk.corrupt(page_id, byte)?;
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
            "reset" => {
                self.disk.reset()?;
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
        let num_pages = self.disk.num_pages()?;
        let mut page = match target {
            Some(id) => self.disk.read(id)?,
            None if num_pages == 0 => self.disk.allocate()?,
            None => {
                let last = self.disk.read(num_pages - 1)?;
                let needed = last.space_needed(tuple.len());
                if needed <= last.free_space() {
                    last
                } else {
                    self.disk.events.emit(Event::PageFull {
                        page_id: last.id(),
                        needed: needed as u16,
                        free: last.free_space() as u16,
                    });
                    self.disk.allocate()?
                }
            }
        };
        let page_id = page.id();
        self.last_page = Some(page_id);
        let info = page.insert_traced(tuple, &mut self.disk.tracer);
        self.disk.flush_ops(page_id);
        let info = info.inspect_err(|e| {
            if let Error::PageFull { needed, free, .. } = e {
                self.disk.events.emit(Event::PageFull {
                    page_id,
                    needed: *needed as u16,
                    free: *free as u16,
                });
            }
        })?;
        self.disk.events.emit(Event::SlotAllocated {
            page_id,
            slot: info.slot,
            reused: info.reused_slot,
        });
        self.disk.events.emit(Event::TupleWritten {
            page_id,
            slot: info.slot,
            offset: info.offset,
            len: info.len,
            preview: preview(tuple),
        });
        self.emit_header(&page);
        self.disk.write(&mut page)?;
        Ok(Output::Inserted {
            page_id,
            slot: info.slot,
            offset: info.offset,
            len: info.len,
        })
    }

    fn emit_header(&mut self, page: &crate::page::Page) {
        self.disk.events.emit(Event::HeaderUpdated {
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
        let n = self.disk.num_pages()?;
        let mut pages = Vec::with_capacity(n as usize);
        for id in 0..n {
            let raw = self.disk.read_raw(id)?;
            pages.push(snapshot::summarize(id, &raw));
        }
        Ok(DbSnapshot {
            storage: self.disk.storage_kind(),
            page_size: PAGE_SIZE,
            pages,
        })
    }

    /// Full detail of one page (including its raw bytes), without emitting events.
    pub fn inspect(&mut self, page_id: PageId) -> Result<PageDetail> {
        let raw = self.disk.read_raw(page_id)?;
        Ok(snapshot::detail(page_id, &raw))
    }

    pub fn sync(&mut self) -> Result<()> {
        self.disk.sync()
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
        // Read verifies the checksum, write recomputes it.
        let crc_runs = ops
            .iter()
            .filter(|o| matches!(o, MicroOp::Repeat { .. }))
            .count();
        assert_eq!(crc_runs, 2);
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
