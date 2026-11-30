import { useEffect, useRef, useState } from "react";

import { useDb } from "../store";

const QUICK = ["insert hello", "fill 20", "delete 0 1", "compact 0", "corrupt 0", "verify 0", "pages", "help"];

export function Console() {
  const lines = useDb((s) => s.consoleLines);
  const run = useDb((s) => s.run);
  const ready = useDb((s) => s.ready);
  const [value, setValue] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  const submit = (cmd: string) => {
    if (!cmd.trim()) return;
    setHistory((h) => [cmd, ...h.filter((x) => x !== cmd)].slice(0, 50));
    setCursor(-1);
    setValue("");
    void run(cmd);
  };

  return (
    <section className="panel console">
      <div className="console-log" ref={logRef}>
        {lines.map((l, i) => (
          <pre key={i} className={`line ${l.kind}`}>
            {l.kind === "in" ? `› ${l.text}` : l.text}
          </pre>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(value);
        }}
      >
        <span className="prompt">glassdb›</span>
        <input
          value={value}
          disabled={!ready}
          placeholder={ready ? "insert hello world" : "starting engine…"}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && history.length) {
              e.preventDefault();
              const c = Math.min(cursor + 1, history.length - 1);
              setCursor(c);
              setValue(history[c]);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              const c = cursor - 1;
              setCursor(Math.max(c, -1));
              setValue(c >= 0 ? history[c] : "");
            }
          }}
        />
      </form>
      <div className="chips">
        {QUICK.map((q) => (
          <button key={q} onClick={() => submit(q)} disabled={!ready}>
            {q}
          </button>
        ))}
      </div>
    </section>
  );
}
