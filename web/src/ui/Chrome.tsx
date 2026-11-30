// The thin layer of UI around the 3D view: breadcrumb, command bar,
// playback controls, settings, and an optional log drawer.

import { useEffect, useRef, useState } from "react";

import { isMuted, setMuted, sfx } from "../audio/sfx";
import { describeEvent } from "../engine/types";
import { LEVEL_NAME, LEVELS, parent, trail, type Focus } from "../nav";
import { useDb } from "../store";

export function Breadcrumb() {
  const focus = useDb((s) => s.focus);
  const go = useDb((s) => s.go);
  const crumbs = trail(focus);
  const depth = LEVELS.indexOf(focus.level);
  const up = parent(focus);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (nav.current) nav.current.scrollLeft = nav.current.scrollWidth;
  }, [focus]);
  return (
    <nav className="crumbs" ref={nav}>
      {up && (
        <button className="up" onClick={() => go(up)} title="Up one level (Esc)">
          ↑
        </button>
      )}
      {crumbs.map((c, i) => (
        <span key={i}>
          {i > 0 && <i>›</i>}
          {i === crumbs.length - 1 ? <b>{c.label}</b> : <button onClick={() => go(c.focus)}>{c.label}</button>}
        </span>
      ))}
      <span className="depth" title="How deep you are">
        {LEVELS.map((l, i) => (
          <em key={l} className={i <= depth ? "on" : ""} title={LEVEL_NAME[l]} />
        ))}
      </span>
    </nav>
  );
}

function suggestions(f: Focus): string[] {
  switch (f.level) {
    case "db":
      return ["insert hello", "fill 400", "scan"];
    case "pool":
      return ["scan", "pool 2", "pool 8", "flush", "fill 1500"];
    case "disk":
      return ["insert hello", "fill 400", "pages"];
    case "page":
      return ["insert hello", `compact ${f.pageId}`, `verify ${f.pageId}`, `corrupt ${f.pageId}`];
    case "row":
      return [`get ${f.pageId} ${f.slot}`, `delete ${f.pageId} ${f.slot}`];
    case "bytes":
    case "bit":
      return f.slot !== null ? [`get ${f.pageId} ${f.slot}`] : [`verify ${f.pageId}`];
    case "cpu":
      return f.slot !== null ? [`get ${f.pageId} ${f.slot}`, "insert hi", `verify ${f.pageId}`] : ["insert hi", `verify ${f.pageId}`];
  }
}

export function CommandBar() {
  const run = useDb((s) => s.run);
  const ready = useDb((s) => s.ready);
  const busy = useDb((s) => s.busy);
  const focus = useDb((s) => s.focus);
  const result = useDb((s) => s.lastResult);
  const [text, setText] = useState("");
  const [past, setPast] = useState<string[]>([]);
  const [idx, setIdx] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  const submit = (cmd: string) => {
    if (!cmd.trim() || busy) return;
    sfx.click();
    void run(cmd);
    setPast((p) => [cmd, ...p.filter((x) => x !== cmd)].slice(0, 50));
    setIdx(-1);
    setText("");
  };

  return (
    <div className="commandbar">
      {result && <div className={`result ${result.kind}`}>{result.text}</div>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <span className="prompt">›</span>
        <input
          ref={input}
          value={text}
          disabled={!ready}
          placeholder={ready ? "type a command, e.g. insert hello   (help for all)" : "starting the engine…"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && past.length) {
              const i = Math.min(idx + 1, past.length - 1);
              setIdx(i);
              setText(past[i]);
              e.preventDefault();
            } else if (e.key === "ArrowDown") {
              const i = Math.max(idx - 1, -1);
              setIdx(i);
              setText(i < 0 ? "" : past[i]);
              e.preventDefault();
            } else if (e.key === "Escape") {
              input.current?.blur();
            }
          }}
        />
        <div className="chips">
          {suggestions(focus).map((s) => (
            <button type="button" key={s} className="chip" disabled={!ready || busy} onClick={() => submit(s)}>
              {s}
            </button>
          ))}
        </div>
      </form>
    </div>
  );
}

const SPEEDS = [
  { label: "slow", ms: 900 },
  { label: "1×", ms: 300 },
  { label: "fast", ms: 40 },
];

const MOVIE_SPEEDS = [
  { label: "🐢 very slow", ms: 2600 },
  { label: "slow", ms: 1300 },
  { label: "quick", ms: 450 },
];

export function MovieBar() {
  const movie = useDb((s) => s.movie);
  const ms = useDb((s) => s.movieMs);
  const go = useDb((s) => s.movieGo);
  const finish = useDb((s) => s.movieFinish);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = useDb.getState().movie;
      if (!m || (e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "ArrowRight") useDb.getState().movieGo(m.step + 1);
      if (e.key === "ArrowLeft") useDb.getState().movieGo(m.step - 1);
      if (e.key === " ") {
        useDb.setState({ movie: { ...m, playing: !m.playing } });
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!movie) return null;
  const n = movie.trace.steps.length;
  const setPlaying = (playing: boolean) => useDb.setState({ movie: { ...movie, playing } });
  return (
    <div className="pill movie">
      <span className="rec">● slow motion</span>
      <button onClick={() => go(movie.step - 1)} title="Previous step (←)">◀</button>
      <button className="primary" onClick={() => setPlaying(!movie.playing)} title="Play / pause (space)">
        {movie.playing ? "❚❚" : "▶"}
      </button>
      <button onClick={() => go(movie.step + 1)} title="Next step (→)">▶</button>
      <span className="progress">
        <i style={{ width: `${((movie.step + 1) / n) * 100}%` }} />
      </span>
      <span className="left">
        {movie.step + 1}/{n}
      </span>
      {MOVIE_SPEEDS.map((s) => (
        <button key={s.label} className={ms === s.ms ? "on" : ""} onClick={() => useDb.setState({ movieMs: s.ms })}>
          {s.label}
        </button>
      ))}
      <button onClick={finish} title="Jump to the end">
        finish ⏭
      </button>
    </div>
  );
}

export function PlaybackPill() {
  const queue = useDb((s) => s.queue.length);
  const current = useDb((s) => s.current);
  const playing = useDb((s) => s.playing);
  const setPlaying = useDb((s) => s.setPlaying);
  const step = useDb((s) => s.step);
  const skip = useDb((s) => s.skip);
  const speedMs = useDb((s) => s.speedMs);
  const setSpeed = useDb((s) => s.setSpeed);
  const filming = useDb((s) => s.movie !== null);
  if ((queue === 0 && playing) || filming) return null;
  return (
    <div className="pill">
      <button onClick={() => setPlaying(!playing)} title={playing ? "Pause" : "Play"}>
        {playing ? "❚❚" : "▶"}
      </button>
      <button onClick={step} disabled={!queue} title="Next event">
        step
      </button>
      <span className="now">{current ? describeEvent(current) : "paused"}</span>
      <span className="left">{queue} left</span>
      {SPEEDS.map((s) => (
        <button key={s.label} className={speedMs === s.ms ? "on" : ""} onClick={() => setSpeed(s.ms)}>
          {s.label}
        </button>
      ))}
      <button onClick={skip} disabled={!queue} title="Show the end result now">
        skip ⏭
      </button>
    </div>
  );
}

export function Settings() {
  const [open, setOpen] = useState(false);
  const storage = useDb((s) => s.storage);
  const persist = useDb((s) => s.persist);
  const boot = useDb((s) => s.boot);
  const run = useDb((s) => s.run);
  const scaleMode = useDb((s) => s.scaleMode);
  const showLog = useDb((s) => s.showLog);
  const setShowLog = useDb((s) => s.setShowLog);
  const [mute, setMute] = useState(isMuted());
  const slowmo = useDb((s) => s.slowmo);
  return (
    <div className="settings">
      <button
        className={`slowmo ${slowmo ? "on" : ""}`}
        onClick={() => useDb.setState({ slowmo: !slowmo })}
        title="Slow motion: replay insert / get / delete / verify step by step on the page"
      >
        🐢 slow-mo {slowmo ? "on" : "off"}
      </button>
      <button
        className="sound"
        onClick={() => {
          setMuted(!mute);
          setMute(!mute);
          if (mute) sfx.click();
        }}
        title={mute ? "Turn sound on" : "Mute"}
      >
        {mute ? "🔇" : "🔊"}
      </button>
      <button className="log-toggle" onClick={() => setShowLog(!showLog)} title="Command and event log">
        log
      </button>
      <button onClick={() => setOpen(!open)} title="Settings">
        ⋯
      </button>
      {open && (
        <div className="menu" onMouseLeave={() => setOpen(false)}>
          <button className="phone-only close" onClick={() => setOpen(false)}>
            ✕
          </button>
          <div className="muted">
            storage: <b>{storage === "opfs" ? "saved in this browser (OPFS)" : storage}</b>
          </div>
          <div className="phone-only menu-row">
            <button className={slowmo ? "on" : ""} onClick={() => useDb.setState({ slowmo: !slowmo })}>
              🐢 slow-mo {slowmo ? "on" : "off"}
            </button>
            <button
              onClick={() => {
                setMuted(!mute);
                setMute(!mute);
              }}
            >
              {mute ? "🔇 sound off" : "🔊 sound on"}
            </button>
            <button
              onClick={() => {
                setShowLog(!showLog);
                setOpen(false);
              }}
            >
              log
            </button>
          </div>
          <label>
            <input type="checkbox" checked={persist} onChange={(e) => void boot(e.target.checked)} /> keep data between visits
          </label>
          <label>
            <input
              type="checkbox"
              checked={scaleMode === "true"}
              onChange={(e) => useDb.setState({ scaleMode: e.target.checked ? "true" : "magnified" })}
            />{" "}
            true byte scale (tiny rows become hairlines)
          </label>
          <button className="danger" onClick={() => confirm("Delete every page?") && void run("reset")}>
            reset database
          </button>
          <a href="https://github.com/hamzafa1d1/glassdb" target="_blank" rel="noreferrer">
            source on GitHub
          </a>
        </div>
      )}
    </div>
  );
}

export function LogDrawer() {
  const show = useDb((s) => s.showLog);
  const lines = useDb((s) => s.consoleLines);
  const history = useDb((s) => s.history);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [lines.length, show]);
  if (!show) return null;
  return (
    <aside className="drawer">
      <section>
        <h3>commands</h3>
        <div className="scroll">
          {lines.map((l, i) => (
            <pre key={i} className={`line ${l.kind}`}>
              {l.kind === "in" ? "› " : ""}
              {l.text}
            </pre>
          ))}
          <div ref={end} />
        </div>
      </section>
      <section>
        <h3>engine events</h3>
        <ol className="scroll events">
          {history
            .slice(-150)
            .reverse()
            .map((e) => (
              <li key={e.seq} className={`t-${e.type}`}>
                <span className="seq">#{e.seq}</span> {describeEvent(e)}
              </li>
            ))}
        </ol>
      </section>
    </aside>
  );
}
