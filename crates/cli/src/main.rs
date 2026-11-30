//! `glassdb [file] [--events | --json]`
//!
//! A native shell over the same engine the browser runs. Handy for testing and
//! for seeing the raw event stream in a terminal.
//!
//! `--json` prints one line per command: `{"response": ..., "snapshot": ...}`.
//! The web test suite replays these to check the UI model against the engine.

mod file_storage;

use std::io::{self, BufRead, Write};

use glassdb_engine::{Database, Output};

use file_storage::FileStorage;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let show_events = args.iter().any(|a| a == "--events");
    let json = args.iter().any(|a| a == "--json");
    let path = args
        .iter()
        .find(|a| !a.starts_with("--"))
        .cloned()
        .unwrap_or("glassdb.db".into());

    let storage = match FileStorage::open(&path) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("cannot open {path}: {e}");
            std::process::exit(1);
        }
    };
    let mut db = Database::new(storage);
    let interactive = atty_stdin();
    if interactive {
        println!("GlassDB phase 1 on {path}. Type `help`, or `exit` to quit.");
    }

    let stdin = io::stdin();
    loop {
        if interactive {
            print!("glassdb> ");
            io::stdout().flush().ok();
        }
        let mut line = String::new();
        if stdin.lock().read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let line = line.trim();
        if line == "exit" || line == "quit" {
            break;
        }
        if line.is_empty() {
            continue;
        }
        let resp = db.execute(line);
        if json {
            let snapshot = db.snapshot().ok();
            let line = serde_json::json!({ "response": resp, "snapshot": snapshot });
            println!("{line}");
            continue;
        }
        if show_events {
            for e in &resp.events {
                println!("  · {}", serde_json::to_string(e).unwrap());
            }
        }
        match (&resp.error, &resp.output) {
            (Some(err), _) => println!("error: {err}"),
            (None, out) => println!("{}", describe(out)),
        }
    }
    // Dirty pages live in the buffer pool until written: write them before exiting.
    if let Err(e) = db.flush_quietly() {
        eprintln!("flush failed: {e}");
    }
}

fn describe(out: &Output) -> String {
    match out {
        Output::None => "ok".into(),
        Output::Message { text } => text.clone(),
        Output::Inserted { page_id, slot, offset, len } => {
            format!("inserted at ({page_id},{slot}): {len} bytes at offset {offset}")
        }
        Output::Tuple { page_id, slot, text, len } => {
            format!("({page_id},{slot}) {len} bytes: {text}")
        }
        Output::Deleted { page_id, slot, garbage_bytes } => format!(
            "deleted ({page_id},{slot}); {garbage_bytes} bytes are garbage until `compact {page_id}`"
        ),
        Output::Compacted { page_id, moved, reclaimed } => {
            format!("page {page_id}: moved {moved} tuple(s), reclaimed {reclaimed} bytes")
        }
        Output::Verified { page_id, checksum } => {
            format!("page {page_id} OK (checksum {checksum:08x})")
        }
    }
}

fn atty_stdin() -> bool {
    use std::io::IsTerminal;
    io::stdin().is_terminal()
}
