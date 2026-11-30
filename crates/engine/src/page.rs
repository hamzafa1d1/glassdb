//! The slotted page: the unit of storage, 8 KB like PostgreSQL.
//!
//! ```text
//!  offset 0                                                         8192
//!  +--------+------+------+-----+------------------+--------+--------+
//!  | header | slot | slot | ... |   free space     | tuple1 | tuple0 |
//!  +--------+------+------+-----+------------------+--------+--------+
//!                               ^ lower            ^ upper
//!           slot array grows -->          <-- tuples grow
//! ```
//!
//! * The **header** (24 bytes) stores the page id, a log sequence number
//!   (used from the WAL phase on), a CRC32 checksum and the `lower`/`upper` bounds.
//! * The **slot array** holds one 4-byte entry per tuple: `(offset, len)`.
//!   Rows are addressed by `(page_id, slot)`, so a tuple can move inside its page
//!   (during compaction) without its address changing.
//! * **Tuples** are packed from the end of the page towards the front.
//! * Free space is whatever lies between `lower` and `upper`.
//!
//! Deleting a tuple only marks its slot dead. The bytes stay on the page as garbage
//! until [`Page::compact`] runs, the same idea as PostgreSQL's `VACUUM`.

use serde::Serialize;

use crate::error::{Error, Result};
use crate::trace::{clip, crc32, AluOp, MicroOp, Tracer};

pub type PageId = u32;

/// Size of every page, in bytes.
pub const PAGE_SIZE: usize = 8192;
/// Size of the page header, in bytes.
pub const HEADER_SIZE: usize = 24;
/// Size of one slot-array entry, in bytes.
pub const SLOT_SIZE: usize = 4;
/// The largest tuple a fresh page can hold.
pub const MAX_TUPLE_SIZE: usize = PAGE_SIZE - HEADER_SIZE - SLOT_SIZE;
/// Version of the on-disk page format.
pub const FORMAT_VERSION: u16 = 1;

// Header field offsets.
const OFF_PAGE_ID: usize = 0; // u32
const OFF_LSN: usize = 4; // u64
const OFF_CHECKSUM: usize = 12; // u32
const OFF_LOWER: usize = 16; // u16
const OFF_UPPER: usize = 18; // u16
const OFF_FLAGS: usize = 20; // u16
const OFF_VERSION: usize = 22; // u16

/// One entry of the slot array.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SlotInfo {
    pub slot: u16,
    pub offset: u16,
    pub len: u16,
    pub live: bool,
}

/// What [`Page::insert`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InsertInfo {
    pub slot: u16,
    pub offset: u16,
    pub len: u16,
    /// True when a dead slot was reused instead of growing the slot array.
    pub reused_slot: bool,
}

/// One tuple moved by [`Page::compact`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct TupleMove {
    pub slot: u16,
    pub from: u16,
    pub to: u16,
    pub len: u16,
}

/// A contiguous range of bytes that holds deleted (unreachable) tuple data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Region {
    pub offset: u16,
    pub len: u16,
}

/// An 8 KB slotted page.
#[derive(Clone, PartialEq, Eq)]
pub struct Page {
    data: Box<[u8; PAGE_SIZE]>,
}

impl std::fmt::Debug for Page {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Page")
            .field("id", &self.id())
            .field("lower", &self.lower())
            .field("upper", &self.upper())
            .field("slots", &self.slot_count())
            .finish()
    }
}

impl Page {
    /// A new, empty page.
    pub fn new(id: PageId) -> Self {
        let mut page = Page {
            data: Box::new([0u8; PAGE_SIZE]),
        };
        page.put_u32(OFF_PAGE_ID, id);
        page.set_lower(HEADER_SIZE as u16);
        page.set_upper(PAGE_SIZE as u16);
        page.put_u16(OFF_VERSION, FORMAT_VERSION);
        page
    }

    /// Rebuilds a page from raw bytes read from storage and checks that the header makes sense.
    /// Does **not** verify the checksum; see [`Page::verify_checksum`].
    pub fn from_bytes(expected_id: PageId, bytes: &[u8; PAGE_SIZE]) -> Result<Self> {
        let page = Page {
            data: Box::new(*bytes),
        };
        page.validate(expected_id)?;
        Ok(page)
    }

    fn validate(&self, expected_id: PageId) -> Result<()> {
        let bad = |reason: String| Error::CorruptPage {
            page_id: expected_id,
            reason,
        };
        if self.version() != FORMAT_VERSION {
            return Err(bad(format!("unknown format version {}", self.version())));
        }
        if self.id() != expected_id {
            return Err(bad(format!("header says page {}", self.id())));
        }
        let (lower, upper) = (self.lower() as usize, self.upper() as usize);
        if lower < HEADER_SIZE || lower > upper || upper > PAGE_SIZE {
            return Err(bad(format!("invalid bounds lower={lower} upper={upper}")));
        }
        if !(lower - HEADER_SIZE).is_multiple_of(SLOT_SIZE) {
            return Err(bad(format!("lower={lower} is not on a slot boundary")));
        }
        for s in self.slots() {
            if s.live {
                let end = s.offset as usize + s.len as usize;
                if (s.offset as usize) < upper || end > PAGE_SIZE {
                    return Err(bad(format!(
                        "slot {} points outside the tuple area",
                        s.slot
                    )));
                }
            }
        }
        Ok(())
    }

    // ----- header accessors -------------------------------------------------

    pub fn id(&self) -> PageId {
        self.get_u32(OFF_PAGE_ID)
    }
    pub fn lsn(&self) -> u64 {
        u64::from_le_bytes(self.data[OFF_LSN..OFF_LSN + 8].try_into().unwrap())
    }
    pub fn set_lsn(&mut self, lsn: u64) {
        self.data[OFF_LSN..OFF_LSN + 8].copy_from_slice(&lsn.to_le_bytes());
    }
    pub fn stored_checksum(&self) -> u32 {
        self.get_u32(OFF_CHECKSUM)
    }
    pub fn lower(&self) -> u16 {
        self.get_u16(OFF_LOWER)
    }
    pub fn upper(&self) -> u16 {
        self.get_u16(OFF_UPPER)
    }
    pub fn flags(&self) -> u16 {
        self.get_u16(OFF_FLAGS)
    }
    pub fn version(&self) -> u16 {
        self.get_u16(OFF_VERSION)
    }
    /// Number of entries in the slot array, live or dead.
    pub fn slot_count(&self) -> u16 {
        ((self.lower() as usize - HEADER_SIZE) / SLOT_SIZE) as u16
    }
    /// Bytes between the end of the slot array and the start of the tuple area.
    pub fn free_space(&self) -> usize {
        (self.upper() - self.lower()) as usize
    }
    pub fn as_bytes(&self) -> &[u8; PAGE_SIZE] {
        &self.data
    }

    // ----- slots --------------------------------------------------------------

    pub fn slot(&self, slot: u16) -> Option<SlotInfo> {
        if slot >= self.slot_count() {
            return None;
        }
        let base = HEADER_SIZE + slot as usize * SLOT_SIZE;
        let offset = self.get_u16(base);
        let len = self.get_u16(base + 2);
        Some(SlotInfo {
            slot,
            offset,
            len,
            live: len != 0,
        })
    }

    pub fn slots(&self) -> impl Iterator<Item = SlotInfo> + '_ {
        (0..self.slot_count()).filter_map(move |i| self.slot(i))
    }

    fn write_slot(&mut self, slot: u16, offset: u16, len: u16) {
        let base = HEADER_SIZE + slot as usize * SLOT_SIZE;
        self.put_u16(base, offset);
        self.put_u16(base + 2, len);
    }

    // ----- tuple operations -----------------------------------------------------

    /// Bytes an insert of `len` bytes would need right now (tuple + a new slot if no dead one is free).
    pub fn space_needed(&self, len: usize) -> usize {
        if self.first_dead_slot().is_some() {
            len
        } else {
            len + SLOT_SIZE
        }
    }

    fn first_dead_slot(&self) -> Option<u16> {
        self.slots().find(|s| !s.live).map(|s| s.slot)
    }

    /// Stores a tuple and returns where it went.
    pub fn insert(&mut self, tuple: &[u8]) -> Result<InsertInfo> {
        self.insert_traced(tuple, &mut Tracer::default())
    }

    /// [`Page::insert`], recording each primitive step in `t`.
    pub fn insert_traced(&mut self, tuple: &[u8], t: &mut Tracer) -> Result<InsertInfo> {
        if tuple.is_empty() {
            return Err(Error::EmptyTuple);
        }
        if tuple.len() > MAX_TUPLE_SIZE {
            return Err(Error::TupleTooLarge {
                len: tuple.len(),
                max: MAX_TUPLE_SIZE,
            });
        }
        let len = tuple.len() as u16;
        t.op(|| MicroOp::Set {
            reg: "len".into(),
            what: "length of the new row".into(),
            value: len as u64,
        });
        let upper = self.load_u16(
            t,
            "upper",
            "header.upper (where row data starts)",
            OFF_UPPER,
        );
        let lower = self.load_u16(
            t,
            "lower",
            "header.lower (end of the slot array)",
            OFF_LOWER,
        );
        let free = (upper - lower) as usize;
        t.op(|| MicroOp::Alu {
            op: AluOp::Sub,
            a: upper as u64,
            b: lower as u64,
            result: free as u64,
            dst: "free".into(),
            why: "free space = upper - lower".into(),
        });

        let reuse = self.first_dead_slot();
        let slot_count = self.slot_count();
        t.op(|| MicroOp::Branch {
            test: match reuse {
                Some(s) => format!("slot {s} is dead, so reuse it"),
                None => "no dead slot, so a new 4-byte slot entry is needed".into(),
            },
            a: reuse.unwrap_or(slot_count) as u64,
            b: slot_count as u64,
            taken: reuse.is_some(),
            why: "look for a dead slot before growing the slot array".into(),
        });
        let needed = self.space_needed(tuple.len());
        if reuse.is_none() {
            t.op(|| MicroOp::Alu {
                op: AluOp::Add,
                a: len as u64,
                b: SLOT_SIZE as u64,
                result: needed as u64,
                dst: "needed".into(),
                why: "row bytes + one slot entry".into(),
            });
        }
        t.op(|| MicroOp::Branch {
            test: "needed <= free".into(),
            a: needed as u64,
            b: free as u64,
            taken: needed <= free,
            why: if needed <= free {
                "it fits on this page".into()
            } else {
                "it does not fit".into()
            },
        });
        if needed > free {
            return Err(Error::PageFull {
                page_id: self.id(),
                needed,
                free,
            });
        }

        let offset = upper - len;
        t.op(|| MicroOp::Alu {
            op: AluOp::Sub,
            a: upper as u64,
            b: len as u64,
            result: offset as u64,
            dst: "offset".into(),
            why: "the row goes right below the current upper".into(),
        });
        self.data[offset as usize..offset as usize + tuple.len()].copy_from_slice(tuple);
        t.op(|| MicroOp::Copy {
            what: "row bytes".into(),
            dst: offset,
            len,
            bytes: clip(tuple),
        });
        self.store_u16(t, "header.upper = offset", OFF_UPPER, offset);

        let slot = match reuse {
            Some(s) => s,
            None => {
                let new_lower = lower + SLOT_SIZE as u16;
                t.op(|| MicroOp::Alu {
                    op: AluOp::Add,
                    a: lower as u64,
                    b: SLOT_SIZE as u64,
                    result: new_lower as u64,
                    dst: "lower".into(),
                    why: "the slot array grows by one entry".into(),
                });
                self.store_u16(t, "header.lower", OFF_LOWER, new_lower);
                slot_count
            }
        };
        let base = self.slot_addr(t, slot);
        self.store_u16(t, &format!("slot[{slot}].offset"), base, offset);
        self.store_u16(t, &format!("slot[{slot}].len"), base + 2, len);
        Ok(InsertInfo {
            slot,
            offset,
            len,
            reused_slot: reuse.is_some(),
        })
    }

    /// Computes the address of a slot entry: `24 + slot * 4`.
    fn slot_addr(&self, t: &mut Tracer, slot: u16) -> usize {
        let scaled = slot as usize * SLOT_SIZE;
        let base = HEADER_SIZE + scaled;
        t.op(|| MicroOp::Alu {
            op: AluOp::Mul,
            a: slot as u64,
            b: SLOT_SIZE as u64,
            result: scaled as u64,
            dst: "tmp".into(),
            why: "each slot entry is 4 bytes".into(),
        });
        t.op(|| MicroOp::Alu {
            op: AluOp::Add,
            a: HEADER_SIZE as u64,
            b: scaled as u64,
            result: base as u64,
            dst: "addr".into(),
            why: format!("slot {slot} starts after the 24-byte header"),
        });
        base
    }

    fn load_u16(&self, t: &mut Tracer, reg: &str, what: &str, addr: usize) -> u16 {
        let v = self.get_u16(addr);
        t.op(|| MicroOp::Load {
            reg: reg.into(),
            what: what.into(),
            addr: addr as u16,
            bytes: self.data[addr..addr + 2].to_vec(),
            value: v as u64,
        });
        v
    }

    fn store_u16(&mut self, t: &mut Tracer, what: &str, addr: usize, v: u16) {
        self.put_u16(addr, v);
        t.op(|| MicroOp::Store {
            what: what.into(),
            addr: addr as u16,
            value: v as u64,
            bytes: v.to_le_bytes().to_vec(),
        });
    }

    /// Returns the bytes of a live tuple.
    pub fn get(&self, slot: u16) -> Result<&[u8]> {
        self.get_traced(slot, &mut Tracer::default())
    }

    /// [`Page::get`], recording each primitive step in `t`.
    pub fn get_traced(&self, slot: u16, t: &mut Tracer) -> Result<&[u8]> {
        let (offset, len) = self.read_slot_traced(t, slot)?;
        let bytes = &self.data[offset as usize..offset as usize + len as usize];
        t.op(|| MicroOp::ReadBytes {
            what: "row bytes".into(),
            src: offset,
            len,
            bytes: clip(bytes),
        });
        Ok(bytes)
    }

    /// Finds a slot entry and checks it is live. Returns `(offset, len)`.
    fn read_slot_traced(&self, t: &mut Tracer, slot: u16) -> Result<(u16, u16)> {
        t.op(|| MicroOp::Set {
            reg: "slot".into(),
            what: "slot number from the row address".into(),
            value: slot as u64,
        });
        let count = self.slot_count();
        t.op(|| MicroOp::Branch {
            test: "slot < slot count".into(),
            a: slot as u64,
            b: count as u64,
            taken: slot < count,
            why: if slot < count {
                "the slot exists".into()
            } else {
                "no such slot".into()
            },
        });
        if slot >= count {
            return Err(Error::SlotOutOfRange {
                page_id: self.id(),
                slot,
            });
        }
        let base = self.slot_addr(t, slot);
        let offset = self.load_u16(t, "offset", &format!("slot[{slot}].offset"), base);
        let len = self.load_u16(t, "len", &format!("slot[{slot}].len"), base + 2);
        t.op(|| MicroOp::Branch {
            test: "len != 0".into(),
            a: len as u64,
            b: 0,
            taken: len != 0,
            why: if len != 0 {
                "the row is live".into()
            } else {
                "a zeroed slot means the row was deleted".into()
            },
        });
        if len == 0 {
            return Err(Error::SlotDead {
                page_id: self.id(),
                slot,
            });
        }
        Ok((offset, len))
    }

    /// Marks a tuple dead. Its bytes stay on the page until [`Page::compact`].
    /// Returns the slot as it was before deletion.
    pub fn delete(&mut self, slot: u16) -> Result<SlotInfo> {
        self.delete_traced(slot, &mut Tracer::default())
    }

    /// [`Page::delete`], recording each primitive step in `t`.
    pub fn delete_traced(&mut self, slot: u16, t: &mut Tracer) -> Result<SlotInfo> {
        let (offset, len) = self.read_slot_traced(t, slot)?;
        let base = HEADER_SIZE + slot as usize * SLOT_SIZE;
        self.store_u16(t, &format!("slot[{slot}].offset = 0"), base, 0);
        self.store_u16(t, &format!("slot[{slot}].len = 0"), base + 2, 0);
        Ok(SlotInfo {
            slot,
            offset,
            len,
            live: true,
        })
    }

    /// Byte ranges in the tuple area that no live slot points to.
    pub fn dead_regions(&self) -> Vec<Region> {
        let mut live: Vec<(usize, usize)> = self
            .slots()
            .filter(|s| s.live)
            .map(|s| (s.offset as usize, s.offset as usize + s.len as usize))
            .collect();
        live.sort_unstable();
        let mut regions = Vec::new();
        let mut cursor = self.upper() as usize;
        for (start, end) in live {
            if start > cursor {
                regions.push(Region {
                    offset: cursor as u16,
                    len: (start - cursor) as u16,
                });
            }
            cursor = cursor.max(end);
        }
        if cursor < PAGE_SIZE {
            regions.push(Region {
                offset: cursor as u16,
                len: (PAGE_SIZE - cursor) as u16,
            });
        }
        regions
    }

    /// Slides live tuples to the end of the page so all garbage becomes free space again.
    /// Slot numbers do not change. Freed bytes are zeroed.
    pub fn compact(&mut self) -> Vec<TupleMove> {
        let mut live: Vec<SlotInfo> = self.slots().filter(|s| s.live).collect();
        // Highest offset first: every tuple moves towards the end (to >= from),
        // so processing from the back never overwrites a tuple not yet moved.
        live.sort_unstable_by_key(|s| std::cmp::Reverse(s.offset));

        let mut moves = Vec::new();
        let mut cursor = PAGE_SIZE as u16;
        for s in live {
            let to = cursor - s.len;
            if to != s.offset {
                self.data
                    .copy_within(s.offset as usize..(s.offset + s.len) as usize, to as usize);
                self.write_slot(s.slot, to, s.len);
                moves.push(TupleMove {
                    slot: s.slot,
                    from: s.offset,
                    to,
                    len: s.len,
                });
            }
            cursor = to;
        }
        let lower = self.lower() as usize;
        self.data[lower..cursor as usize].fill(0);
        self.set_upper(cursor);
        moves
    }

    // ----- checksums --------------------------------------------------------------

    /// CRC32 of the whole page, with the checksum field itself counted as zeros.
    pub fn compute_checksum(&self) -> u32 {
        self.compute_checksum_traced(&mut Tracer::default())
    }

    /// CRC32 of the page with the checksum field treated as zeros.
    pub fn compute_checksum_traced(&self, t: &mut Tracer) -> u32 {
        crc32(
            &[
                &self.data[..OFF_CHECKSUM],
                &[0u8; 4],
                &self.data[OFF_CHECKSUM + 4..],
            ],
            t,
        )
    }

    /// Loads the checksum stored in the header.
    pub fn load_checksum_traced(&self, t: &mut Tracer) -> u32 {
        let v = self.stored_checksum();
        t.op(|| MicroOp::Load {
            reg: "stored".into(),
            what: "header.checksum".into(),
            addr: OFF_CHECKSUM as u16,
            bytes: self.data[OFF_CHECKSUM..OFF_CHECKSUM + 4].to_vec(),
            value: v as u64,
        });
        v
    }

    /// Recomputes the checksum and stores it in the header. Called right before a write.
    pub fn seal(&mut self) -> u32 {
        self.seal_traced(&mut Tracer::default())
    }

    /// [`Page::seal`], recording each primitive step in `t`.
    pub fn seal_traced(&mut self, t: &mut Tracer) -> u32 {
        let c = self.compute_checksum_traced(t);
        self.put_u32(OFF_CHECKSUM, c);
        t.op(|| MicroOp::Store {
            what: "header.checksum".into(),
            addr: OFF_CHECKSUM as u16,
            value: c as u64,
            bytes: c.to_le_bytes().to_vec(),
        });
        c
    }

    pub fn verify_checksum(&self) -> Result<()> {
        let stored = self.stored_checksum();
        let computed = self.compute_checksum();
        if stored == computed {
            Ok(())
        } else {
            Err(Error::ChecksumMismatch {
                page_id: self.id(),
                stored,
                computed,
            })
        }
    }

    // ----- little-endian helpers ---------------------------------------------------

    fn get_u16(&self, at: usize) -> u16 {
        u16::from_le_bytes([self.data[at], self.data[at + 1]])
    }
    fn put_u16(&mut self, at: usize, v: u16) {
        self.data[at..at + 2].copy_from_slice(&v.to_le_bytes());
    }
    fn get_u32(&self, at: usize) -> u32 {
        u32::from_le_bytes(self.data[at..at + 4].try_into().unwrap())
    }
    fn put_u32(&mut self, at: usize, v: u32) {
        self.data[at..at + 4].copy_from_slice(&v.to_le_bytes());
    }
    fn set_lower(&mut self, v: u16) {
        self.put_u16(OFF_LOWER, v);
    }
    fn set_upper(&mut self, v: u16) {
        self.put_u16(OFF_UPPER, v);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_page_is_empty() {
        let p = Page::new(7);
        assert_eq!(p.id(), 7);
        assert_eq!(p.slot_count(), 0);
        assert_eq!(p.free_space(), PAGE_SIZE - HEADER_SIZE);
        assert!(p.dead_regions().is_empty());
    }

    #[test]
    fn insert_and_get() {
        let mut p = Page::new(0);
        let a = p.insert(b"hello").unwrap();
        let b = p.insert(b"world!").unwrap();
        assert_eq!((a.slot, a.offset, a.len), (0, 8187, 5));
        assert_eq!((b.slot, b.offset, b.len), (1, 8181, 6));
        assert_eq!(p.get(0).unwrap(), b"hello");
        assert_eq!(p.get(1).unwrap(), b"world!");
        assert_eq!(p.lower() as usize, HEADER_SIZE + 2 * SLOT_SIZE);
        assert_eq!(p.upper(), 8181);
    }

    #[test]
    fn delete_leaves_garbage_until_compact() {
        let mut p = Page::new(0);
        p.insert(b"aaaa").unwrap();
        p.insert(b"bbbb").unwrap();
        p.insert(b"cccc").unwrap();
        let free_before = p.free_space();
        p.delete(1).unwrap();
        assert_eq!(p.free_space(), free_before, "delete does not free space");
        assert_eq!(
            p.dead_regions(),
            vec![Region {
                offset: 8184,
                len: 4
            }]
        );
        assert_eq!(
            &p.as_bytes()[8184..8188],
            b"bbbb",
            "deleted bytes are still on the page"
        );
        assert!(matches!(p.get(1), Err(Error::SlotDead { .. })));

        let moves = p.compact();
        assert_eq!(
            moves,
            vec![TupleMove {
                slot: 2,
                from: 8180,
                to: 8184,
                len: 4
            }]
        );
        assert_eq!(p.free_space(), free_before + 4);
        assert!(p.dead_regions().is_empty());
        assert_eq!(p.get(0).unwrap(), b"aaaa");
        assert_eq!(p.get(2).unwrap(), b"cccc");
        assert!(p.as_bytes()[p.lower() as usize..p.upper() as usize]
            .iter()
            .all(|&b| b == 0));
    }

    #[test]
    fn dead_slot_is_reused() {
        let mut p = Page::new(0);
        p.insert(b"x").unwrap();
        p.insert(b"y").unwrap();
        p.delete(0).unwrap();
        let info = p.insert(b"z").unwrap();
        assert_eq!(info.slot, 0);
        assert!(info.reused_slot);
        assert_eq!(p.slot_count(), 2);
    }

    #[test]
    fn page_fills_up() {
        let mut p = Page::new(0);
        let tuple = [1u8; 100];
        let mut n = 0;
        while p.insert(&tuple).is_ok() {
            n += 1;
        }
        // Each insert costs 104 bytes (100 + 4-byte slot).
        assert_eq!(n, (PAGE_SIZE - HEADER_SIZE) / 104);
        assert!(matches!(p.insert(&tuple), Err(Error::PageFull { .. })));
    }

    #[test]
    fn largest_tuple_fits_exactly() {
        let mut p = Page::new(0);
        p.insert(&vec![9u8; MAX_TUPLE_SIZE]).unwrap();
        assert_eq!(p.free_space(), 0);
        assert!(matches!(
            Page::new(0).insert(&vec![0u8; MAX_TUPLE_SIZE + 1]),
            Err(Error::TupleTooLarge { .. })
        ));
    }

    #[test]
    fn checksum_detects_a_flipped_bit() {
        let mut p = Page::new(3);
        p.insert(b"important").unwrap();
        p.seal();
        p.verify_checksum().unwrap();
        let mut bytes = *p.as_bytes();
        bytes[8190] ^= 0b0000_0100;
        let damaged = Page::from_bytes(3, &bytes).unwrap();
        assert!(matches!(
            damaged.verify_checksum(),
            Err(Error::ChecksumMismatch { .. })
        ));
    }

    #[test]
    fn from_bytes_rejects_bad_headers() {
        let p = Page::new(1);
        assert!(Page::from_bytes(2, p.as_bytes()).is_err(), "wrong page id");
        let mut bytes = *p.as_bytes();
        bytes[OFF_LOWER] = 0xFF;
        bytes[OFF_LOWER + 1] = 0xFF;
        assert!(Page::from_bytes(1, &bytes).is_err(), "lower past upper");
    }

    /// Random inserts, deletes and compactions, checked against a plain map.
    #[test]
    fn randomized_against_model() {
        use std::collections::BTreeMap;
        let mut rng = 0x2545_F491_4F6C_DD1Du64;
        let mut next = || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng
        };
        for _round in 0..50 {
            let mut p = Page::new(0);
            let mut model: BTreeMap<u16, Vec<u8>> = BTreeMap::new();
            for _ in 0..400 {
                match next() % 10 {
                    0..=5 => {
                        let len = 1 + (next() % 200) as usize;
                        let byte = (next() % 256) as u8;
                        let t = vec![byte; len];
                        if let Ok(info) = p.insert(&t) {
                            model.insert(info.slot, t);
                        }
                    }
                    6..=8 => {
                        if let Some(&slot) =
                            model.keys().nth((next() as usize) % model.len().max(1))
                        {
                            p.delete(slot).unwrap();
                            model.remove(&slot);
                        }
                    }
                    _ => {
                        p.compact();
                    }
                }
                for (slot, t) in &model {
                    assert_eq!(p.get(*slot).unwrap(), t.as_slice());
                }
                let live = p.slots().filter(|s| s.live).count();
                assert_eq!(live, model.len());
                let used: usize = p.slots().filter(|s| s.live).map(|s| s.len as usize).sum();
                let garbage: usize = p.dead_regions().iter().map(|r| r.len as usize).sum();
                assert_eq!(used + garbage, PAGE_SIZE - p.upper() as usize);
            }
        }
    }
}
