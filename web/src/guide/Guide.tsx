// Glim, the guide: a small glass block that explains whatever you point at,
// narrates what the engine is doing, and introduces each zoom level.
//
// Priority: the part under the pointer > the current CPU step > the engine
// event being played > the current level's introduction.

import { useEffect, useState } from "react";

import { sfx } from "../audio/sfx";
import { LEVEL_NAME } from "../nav";
import { isTouch } from "../scene/common";
import { useDb } from "../store";
import type { Object3D } from "three";

import { movieAnchor } from "../model/calc";
import { eventAnchor, levelAnchor, opAnchor } from "./anchors";
import { LEVEL_TOPIC, sayEvent, sayOp, TOPICS, type Say } from "./topics";

/** How long an event stays explained after it played. */
const EVENT_HOLD_MS = 3500;
/** Above this many queued events (e.g. `fill 400`), narration pauses. */
const NARRATE_MAX_QUEUE = 60;

type Target = { key?: string; object?: Object3D } | null;

function useSay(): { say: Say; source: "hover" | "cpu" | "event" | "level"; target: Target } {
  const hover = useDb((s) => s.hover);
  const focus = useDb((s) => s.focus);
  const current = useDb((s) => s.current);
  const currentAt = useDb((s) => s.currentAt);
  const queue = useDb((s) => s.queue.length);
  const narrate = useDb((s) => s.narrate);
  const trace = useDb((s) => s.cpuTrace);
  const step = useDb((s) => s.cpuStep);
  const movie = useDb((s) => s.movie);
  const [, tick] = useState(0);

  // Re-render once an event's explanation should expire.
  useEffect(() => {
    if (!current) return;
    const t = setTimeout(() => tick((n) => n + 1), EVENT_HOLD_MS + 50);
    return () => clearTimeout(t);
  }, [current, currentAt]);

  if (hover) return { say: { ...TOPICS[hover.topic], detail: hover.detail }, source: "hover", target: hover.object ? { object: hover.object } : null };

  if (movie && focus.level === "page") {
    const s = movie.trace.steps[movie.step];
    if (s) {
      const key = movieAnchor(s);
      const say = s.kind === "op" ? sayOp(s.op) : (sayEvent(s.event) ?? { title: "Engine step", does: s.text });
      return { say, source: "cpu", target: key ? { key } : null };
    }
  }

  if (focus.level === "cpu" && trace) {
    const s = trace.steps[step];
    if (s) {
      return s.kind === "op"
        ? { say: sayOp(s.op), source: "cpu", target: { key: opAnchor(s.op) } }
        : { say: sayEvent(s.event) ?? { title: "Engine step", does: s.text }, source: "cpu", target: { key: "alu" } };
    }
  }

  if (narrate && current && queue < NARRATE_MAX_QUEUE && performance.now() - currentAt < EVENT_HOLD_MS) {
    const say = sayEvent(current);
    const key = eventAnchor(current);
    if (say) return { say, source: "event", target: key ? { key } : null };
  }

  if (queue >= NARRATE_MAX_QUEUE)
    return {
      say: { title: "Working…", does: `${queue} events to go. That's too fast to narrate, so I'll stay quiet until it's done.`, why: "Use the playback controls at the top to slow down or skip." },
      source: "event",
      target: null,
    };

  const key = levelAnchor(focus);
  return { say: TOPICS[LEVEL_TOPIC[focus.level]], source: "level", target: key ? { key } : null };
}

function Avatar({ talking, mood }: { talking: boolean; mood: "normal" | "alarm" }) {
  return (
    <svg viewBox="0 0 80 80" className={`glim ${talking ? "talking" : ""} ${mood}`} aria-hidden>
      <defs>
        <linearGradient id="glim-body" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#c9bbff" stopOpacity="0.95" />
          <stop offset="1" stopColor="#6a52e0" stopOpacity="0.9" />
        </linearGradient>
      </defs>
      <ellipse cx="40" cy="75" rx="20" ry="3.5" fill="#000" opacity="0.35" className="shadow" />
      <g className="body">
        <rect x="12" y="14" width="56" height="54" rx="14" fill="url(#glim-body)" />
        <rect x="12" y="14" width="56" height="54" rx="14" fill="none" stroke="#efeaff" strokeOpacity="0.6" strokeWidth="1.5" />
        {/* glass sheen */}
        <path d="M20 22 Q22 18 30 18 L36 18 Q26 26 22 40 Z" fill="#fff" opacity="0.35" />
        {/* tiny page-stripes inside the glass: it's a database, after all */}
        <rect x="24" y="54" width="32" height="3" rx="1.5" fill="#3d8bd6" opacity="0.7" />
        <rect x="24" y="59" width="32" height="3" rx="1.5" fill="#4dbf6a" opacity="0.7" />
        <g className="look">
        <g className="eyes">
          <ellipse cx="31" cy="36" rx="4.2" ry="5.5" fill="#0d0a24" />
          <ellipse cx="51" cy="36" rx="4.2" ry="5.5" fill="#0d0a24" />
          <circle cx="32.5" cy="34" r="1.5" fill="#fff" />
          <circle cx="52.5" cy="34" r="1.5" fill="#fff" />
        </g>
        </g>
        <g className="arm">
          <line x1="64" y1="46" x2="79" y2="46" stroke="#b7a6ff" strokeWidth="4.5" strokeLinecap="round" />
          <circle cx="80" cy="46" r="4" fill="#efeaff" />
        </g>
        <path className="mouth" d="M34 46 Q41 51 48 46" stroke="#0d0a24" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export function Guide() {
  const open = useDb((s) => s.guideOpen);
  const narrate = useDb((s) => s.narrate);
  const focus = useDb((s) => s.focus);
  const movie = useDb((s) => s.movie);
  const { say, source, target } = useSay();
  const targetKey = target?.key ?? (target?.object ? target.object.uuid : "");
  useEffect(() => {
    useDb.setState({ pointTarget: target });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);
  const [talking, setTalking] = useState(false);
  // Phones: show one line, expand on demand.
  const phone = window.matchMedia("(max-width: 700px)").matches;
  const [more, setMore] = useState(false);
  const key = say.title + (say.detail ?? "") + (say.does ?? "");

  useEffect(() => {
    if (open && source !== "hover") sfx.talk();
    setMore(false);
    setTalking(true);
    const t = setTimeout(() => setTalking(false), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const alarm = /corrupt|sabotage/i.test(say.title);

  return (
    <div className={`guide ${open ? "open" : ""}`}>
      {open && (
        <div className={`bubble ${source}`} key={key}>
          <div className="bubble-head">
            <b>{say.title}</b>
            <span className="tag">{source === "hover" ? (isTouch() ? "you tapped · tap again to open" : "you're pointing at") : source === "level" ? `${LEVEL_NAME[focus.level]} level` : source === "cpu" ? (movie ? "slow motion" : "this step") : "happening now"}</span>
          </div>
          {say.detail && <div className="detail">{say.detail}</div>}
          {phone && !more ? (
            <p onClick={() => setMore(true)}>
              {say.does ?? say.what}
              {(say.why || (say.what && say.does)) && <button className="more">why? ▾</button>}
            </p>
          ) : (
            <>
              {say.what && (
                <p>
                  <i>What</i>
                  {say.what}
                </p>
              )}
              {say.does && (
                <p>
                  <i>Does</i>
                  {say.does}
                </p>
              )}
              {say.why && (
                <p>
                  <i>Why</i>
                  {say.why}
                </p>
              )}
            </>
          )}
          <div className="bubble-foot">
            <label>
              <input type="checkbox" checked={narrate} onChange={(e) => useDb.setState({ narrate: e.target.checked })} /> narrate engine events
            </label>
            <button className="ghost" onClick={() => useDb.setState({ guideOpen: false })} title="Hide (click Glim to bring me back)">
              hide
            </button>
          </div>
        </div>
      )}
      <button
        className="avatar"
        onClick={() => useDb.setState({ guideOpen: !open })}
        title={open ? "Glim, your guide. Point at anything to ask about it." : "Show Glim, your guide"}
      >
        <Avatar talking={talking && open} mood={alarm ? "alarm" : "normal"} />
      </button>
    </div>
  );
}
