//! CPU-level tracing: the primitive operations the engine performs.
//!
//! When tracing is on, page code records each low-level step it takes: loading a
//! header field into a "register", subtracting two numbers, splitting a `u16`
//! into two little-endian bytes, copying bytes, one round of the CRC32 loop...
//! The values come from the same variables the real code uses, so the CPU view
//! in the UI shows what actually happened, one step at a time.
//!
//! These are the engine's operations, not literal machine instructions: the
//! browser compiles the WebAssembly to native code itself and doesn't let pages
//! observe that.
//!
//! Tracing is only switched on for single-row commands (`insert`, `get`,
//! `delete`, `verify`). Bulk commands like `fill` would produce millions of steps.

use serde::Serialize;

/// Maximum bytes copied into a `Copy` / `ReadBytes` op (keeps events small).
pub const MAX_OP_BYTES: usize = 64;
/// How many CRC32 loop iterations are recorded in full at the start of a checksum.
pub const CRC_STEPS_SHOWN: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AluOp {
    Add,
    Sub,
    Mul,
    Xor,
    And,
    Shr,
    Not,
}

/// One primitive step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MicroOp {
    /// Read a little-endian integer from page memory into a register.
    Load {
        reg: String,
        what: String,
        addr: u16,
        bytes: Vec<u8>,
        value: u64,
    },
    /// Put a constant or argument into a register.
    Set {
        reg: String,
        what: String,
        value: u64,
    },
    /// Arithmetic or logic in the ALU: `dst = a <op> b`.
    Alu {
        op: AluOp,
        a: u64,
        b: u64,
        result: u64,
        dst: String,
        why: String,
    },
    /// A comparison that decides which way the code goes.
    Branch {
        test: String,
        a: u64,
        b: u64,
        taken: bool,
        why: String,
    },
    /// Write an integer to page memory as little-endian bytes.
    Store {
        what: String,
        addr: u16,
        value: u64,
        bytes: Vec<u8>,
    },
    /// Copy bytes into page memory (`bytes` holds at most [`MAX_OP_BYTES`]).
    Copy {
        what: String,
        dst: u16,
        len: u16,
        bytes: Vec<u8>,
    },
    /// Read bytes out of page memory (`bytes` holds at most [`MAX_OP_BYTES`]).
    ReadBytes {
        what: String,
        src: u16,
        len: u16,
        bytes: Vec<u8>,
    },
    /// One iteration of the table-driven CRC32 loop:
    /// `crc_out = TABLE[(crc_in ^ byte) & 0xFF] ^ (crc_in >> 8)`.
    CrcStep {
        index: u16,
        byte: u8,
        crc_in: u32,
        table_index: u8,
        table_value: u32,
        crc_out: u32,
    },
    /// `count` more iterations of the same loop, not recorded individually.
    Repeat { what: String, count: u32 },
}

/// Collects micro-ops while tracing is on. Building an op costs nothing when off.
#[derive(Debug, Default)]
pub struct Tracer {
    on: bool,
    ops: Vec<MicroOp>,
}

impl Tracer {
    pub fn enabled(&self) -> bool {
        self.on
    }
    pub fn set_enabled(&mut self, on: bool) {
        self.on = on;
        if !on {
            self.ops.clear();
        }
    }
    #[inline]
    pub fn op(&mut self, make: impl FnOnce() -> MicroOp) {
        if self.on {
            self.ops.push(make());
        }
    }
    pub fn drain(&mut self) -> Vec<MicroOp> {
        std::mem::take(&mut self.ops)
    }
}

/// Clips a byte slice for an op.
pub fn clip(bytes: &[u8]) -> Vec<u8> {
    bytes[..bytes.len().min(MAX_OP_BYTES)].to_vec()
}

// ----- CRC32 ------------------------------------------------------------------

/// The CRC32 (IEEE 802.3) lookup table, built at compile time.
pub const CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

/// CRC32 over several byte slices (treated as one stream), recording the
/// first few loop iterations in `t`.
pub fn crc32(parts: &[&[u8]], t: &mut Tracer) -> u32 {
    let total: usize = parts.iter().map(|p| p.len()).sum();
    t.op(|| MicroOp::Set {
        reg: "crc".into(),
        what: "CRC starts with all 32 bits set".into(),
        value: 0xFFFF_FFFF,
    });
    let mut crc: u32 = 0xFFFF_FFFF;
    let mut index = 0usize;
    for part in parts {
        for &byte in *part {
            let table_index = ((crc ^ byte as u32) & 0xFF) as u8;
            let table_value = CRC_TABLE[table_index as usize];
            let next = table_value ^ (crc >> 8);
            if index < CRC_STEPS_SHOWN {
                let crc_in = crc;
                t.op(|| MicroOp::CrcStep {
                    index: index as u16,
                    byte,
                    crc_in,
                    table_index,
                    table_value,
                    crc_out: next,
                });
            }
            crc = next;
            index += 1;
        }
    }
    if total > CRC_STEPS_SHOWN {
        t.op(|| MicroOp::Repeat {
            what: "same CRC step for every remaining byte of the page".into(),
            count: (total - CRC_STEPS_SHOWN) as u32,
        });
    }
    let result = !crc;
    t.op(|| MicroOp::Alu {
        op: AluOp::Not,
        a: crc as u64,
        b: 0,
        result: result as u64,
        dst: "crc".into(),
        why: "flip all bits to finish the CRC".into(),
    });
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_reference_implementation() {
        let data: Vec<u8> = (0..9000u32).map(|i| (i * 31 % 251) as u8).collect();
        let mut t = Tracer::default();
        assert_eq!(crc32(&[&data], &mut t), crc32fast::hash(&data));
        assert_eq!(
            crc32(&[&data[..10], &data[10..]], &mut t),
            crc32fast::hash(&data)
        );
        assert_eq!(crc32(&[b"123456789"], &mut t), 0xCBF4_3926);
    }

    #[test]
    fn records_only_when_enabled() {
        let mut t = Tracer::default();
        crc32(&[b"hello"], &mut t);
        assert!(t.drain().is_empty());
        t.set_enabled(true);
        crc32(&[b"hello"], &mut t);
        let ops = t.drain();
        // set, 4 steps, repeat, not
        assert_eq!(ops.len(), 7);
        assert!(matches!(ops[5], MicroOp::Repeat { count: 1, .. }));
    }
}
