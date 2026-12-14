import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import './steps.css';
import './detect.css';
import { TopBar } from '../chrome/TopBar';
import { IconCheck } from '../chrome/Icons';
import { Scene } from '../scene';
import { LIMITS, makeObjects, shapeOf, useDemo, useDemoExtra, type SceneObject } from '../store';
import { CLIP, clipTimeNear as fmt, num as n, wordLower } from '../format';
import { go } from '../nav';
import { prefersReducedMotion } from '../ui';
import { ObjectLanes, type Gap } from '../parts/ObjectLanes';
import { StopConfirm } from '../parts/StopConfirm';
import { flow, reachedFor } from '../parts/flow';
import { KIND_NOUN, REGION, boundPoly, findRegions, maskUrl, norm, shapeBox, shapePath, type Region, type RegionId, type Shape } from '../sceneRegions';
import { areaOf, hitObject, hitRegion, inShape, maskOf, snapRegion } from '../regionHit';
import { FrontMasks } from '../parts/ShapeMasks';

const maskFor = (id: RegionId) => maskUrl('dm', id);
/** A fresh key for a short-lived thing (a feedback dot, a closing shape, a scan, a pill message). */
let seq = 0;
const nextKey = () => ++seq;

/* Detect (v5-detect.html): simulated detection with progress along the filmstrip and the frame outlined,
   then the object list (rename, remove + Undo), object lanes with hatched gaps (click = jump),
   and the frame tools. Every object is outlined with its exact shape (sceneRegions.ts, the scene's
   "instance masks"): clicking inside a shape selects it (smallest on top, like the app's mask hit test),
   clicking an unmarked thing adds it with its edges found, "+ Add area" adds with Auto / Box (rectangle) /
   Free shape (a drawn shape snaps to the thing it mostly covers, IoU ≥ 0.5, or stays a custom area),
   "Remove" takes the WHOLE object under a click (or the one a dragged box mostly covers) out of the frame and the list
   (round 17 R2); taking it out of about a second around the playhead is "Remove from here" in the row's ⋯ menu (R3);
   add by name runs a short detection that marks every match. "Stop detecting"
   asks first, like Render's Cancel (ruling R8).
   Round 16: the tools are a vertical rail on the frame's left edge (R5); clicking the active tool again or Esc turns
   it off ("no tool": clicks only select) (R7); the direction pill sits in a thin band above the picture and also shows
   what a click on the frame just did (R7); round 17: that strip also carries action messages with Undo (R4), the rail
   ends in Undo / Redo tiles with a history of every list edit (R6); hovering an object (or focusing its number) shows "<name> · N% found". */

type Box = [number, number, number, number];
/** One undoable edit of the object list (round 17 R6): the list before and after, plus the words for the messages. */
interface Hist { label: string; before: DetObj[]; after: DetObj[]; sel: number | null; undoMsg: string; redoMsg: string }
interface DetObj {
  id: number; name: string; box: Box; shape: Shape; gaps: Gap[]; color: SceneObject['color'];
  partial?: number; pending?: boolean; fresh?: boolean;
}
/** pick = Select or add, add = + Add area, sub = Remove (whole object), none = no tool (clicks only select) */
type Mode = 'pick' | 'add' | 'sub' | 'none';
type Tool = 'auto' | 'rect' | 'free';

const MSG_MS = 5000, FADE_MS = 240;
const DUR = CLIP.seconds, FRAMES = CLIP.frames, RUN_MS = 7000, SCAN_MS = 1600, SNAP = .5;
const pct = (o: DetObj) => Math.round((1 - o.gaps.reduce((s, g) => s + g[1] - g[0], 0)) * 100);
const inGap = (o: DetObj, t: number) => o.gaps.find(g => t >= g[0] && t < g[1]);
const firstSeen = (o: DetObj) => { let t = 0; for (const g of [...o.gaps].sort((a, b) => a[0] - b[0])) { if (g[0] <= t + 1e-6) t = Math.max(t, g[1]); else break; } return t; };
const P = (v: number, of: number) => (v / of) * 100 + '%';
/* A badge sits on its box's top-left corner, kept inside the frame (cqw = the frame's width; the frame is a size
   container, 2100 × 900 scene units, so 1 unit = 1/21 cqw across and down). */
const badgeAt = (b: Box): CSSProperties => ({
  left: `clamp(${-b[0] / 21}cqw + 2px, -12px, ${(2100 - b[0]) / 21}cqw - 26px)`,
  top: `clamp(${-b[1] / 21}cqw + 2px, -12px, ${(900 - b[1]) / 21}cqw - 26px)`,
});
const CHECK = <IconCheck size={11} />;
const regionOf = (o: DetObj): Region | null => (o.shape.kind === 'region' ? REGION[o.shape.id] : null);
const listNames = (names: string[]) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
/** Enter on a focused control activates that control; it must not also close a half-drawn shape. */
const onControl = (t: EventTarget | null) => t instanceof Element && !!t.closest('button, a, input, textarea, select, [role=radio], [role=slider], [tabindex]:not([tabindex="-1"])');


/** What Detect hands back to the project: settled objects (a scan still running is left out). */
const toSceneObjects = (list: DetObj[]): SceneObject[] => list.filter(o => !o.pending).map(o => ({ id: o.id, label: o.name, color: o.color, box: o.box, shape: o.shape }));

function initial(objects: SceneObject[]): DetObj[] {
  return objects.map(o => {
    const s = shapeOf(o);
    const shape: Shape = s ?? { kind: 'poly', pts: boundPoly([o.box[0], o.box[1], o.box[2], o.box[1], o.box[2], o.box[3], o.box[0], o.box[3]]) ?? [0, 0, 10, 0, 10, 10] };
    const r = shape.kind === 'region' ? REGION[shape.id] : null;
    return { id: o.id, name: o.label, box: [...o.box] as Box, shape, gaps: r ? r.gaps.map(g => [...g] as Gap) : [], partial: r?.partial, color: o.color };
  });
}

/** label = the accessible name and tooltip, short = the visible name under the icon in the rail (round 16 follow-up) */
const TOOLS: { k: Tool; label: string; short: string; icon: ReactNode }[] = [
  { k: 'auto', label: 'Auto', short: 'Auto', icon: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m4 20 10-10M14 4v3M18.5 5.5l-2 2M20 10h-3M12 7l3 3" /></svg> },
  { k: 'rect', label: 'Box (rectangle)', short: 'Box', icon: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="6" width="16" height="12" rx="1.5" /></svg> },
  { k: 'free', label: 'Free shape', short: 'Free', icon: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 17 8 6l7 3 4 8-9 2z" /><circle cx="5" cy="17" r="1.6" fill="currentColor" /></svg> },
];

export default function Detect() {
  const { dispatch, current } = useDemo();
  const { setObjects } = useDemoExtra();
  const [objs, setObjs] = useState<DetObj[]>(() => initial(current?.objects ?? []));
  const [auto] = useState(() => flow.autoDetect);
  const [phase, setPhase] = useState<'running' | 'ready'>(auto ? 'running' : 'ready');
  const [runKey, setRunKey] = useState(0);
  const [prog, setProg] = useState(auto ? 0 : 1);
  const [head, setHead] = useState(.40);
  const [sel, setSel] = useState<number | null>(() => (auto ? null : objs.some(o => o.id === 5) ? 5 : objs[0]?.id ?? null));
  const [mode, setMode] = useState<Mode>('pick');
  const [tool, setTool] = useState<Tool>('auto');
  const [status, setStatus] = useState<ReactNode>(null);
  const [confirming, setConfirming] = useState(false);
  const [scan, setScan] = useState<{ key: number; word: string } | null>(null);
  const [hover, setHover] = useState<{ obj: number | null; region: RegionId | null }>({ obj: null, region: null });
  const [focusObj, setFocusObj] = useState<number | null>(null); // the object whose number has keyboard focus
  const [lastLbl, setLastLbl] = useState<number | null>(null); // where the hover label was last, so it fades out in place
  // what a click on the frame just did, shown in the direction pill for a moment (the panel's status keeps Undo)
  const [flash, setFlash] = useState<{ k: number; text: string; undo?: boolean } | null>(null);
  // the history of list edits (round 17 R6): `past` undoes newest first, `fut` redoes; a new edit clears `fut`
  const [hist, setHist] = useState<{ past: Hist[]; fut: Hist[] }>({ past: [], fut: [] });
  const histRef = useRef(hist);
  const [leaving, setLeaving] = useState<number[]>([]); // objects fading out after Remove, still in the list for ~0.24 s
  const leavingRef = useRef<number[]>([]);
  const [menu, setMenu] = useState<{ id: number; x: number; y: number; up: boolean } | null>(null); // a row's ⋯ menu
  const flashT = useRef(0);
  const [draft, setDraft] = useState<number[]>([]); // Free shape points so far (scene units)
  const [closing, setClosing] = useState<{ k: number; pts: number[] } | null>(null);
  const stopBtn = useRef<HTMLButtonElement>(null);
  const objsRef = useRef(objs), confirmRef = useRef(false), focusGo = useRef(false);
  useEffect(() => { objsRef.current = objs; }, [objs]);
  useEffect(() => { confirmRef.current = confirming; }, [confirming]);
  const phaseRef = useRef<'running' | 'ready'>(phase), scanRef = useRef(false);
  useEffect(() => { phaseRef.current = phase; scanRef.current = !!scan; });
  const menuRef = useRef(menu);
  useEffect(() => { menuRef.current = menu; }, [menu]);
  const [dots, setDots] = useState<{ k: number; x: number; y: number; add: boolean }[]>([]);
  const notYet = useRef<DetObj[]>([]); // objects a Stop came too early for; Detect again looks for them again
  const nextId = useRef(Math.max(5, ...objs.map(o => o.id)) + 1);
  const frame = useRef<HTMLDivElement>(null);
  const lanesBox = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const liveRect = useRef<SVGRectElement>(null), liveLine = useRef<SVGLineElement>(null);
  const drag = useRef<{ id: number; x0: number; y0: number; cx: number; cy: number; moved: boolean; touch: boolean } | null>(null);
  const draftRef = useRef<number[]>([]);
  const scanTimer = useRef(0);
  const timers = useRef<number[]>([]);
  useEffect(() => () => { timers.current.forEach(id => window.clearTimeout(id)); window.clearTimeout(scanTimer.current); window.clearTimeout(flashT.current); }, []);
  const running = phase === 'running';
  const t = running ? Math.min(.999, prog) : head;
  const drawing = mode === 'add' && tool !== 'auto';
  /** a drag draws a box: + Add area's Rectangle, and − Remove area (a click there removes at the point) */
  const boxing = (mode === 'add' && tool === 'rect') || mode === 'sub';

  useEffect(() => { flow.autoDetect = false; }, []);

  const finish = useCallback((done: boolean) => {
    const list = objsRef.current, part = list.find(o => o.partial);
    setPhase('ready'); setProg(1); setHead(.40); setMode('pick'); setConfirming(false);
    // finishing while "Stop detecting?" is open removes the focused button: hand focus to Continue, as Stop does
    if (confirmRef.current) focusGo.current = true;
    setSel((part ?? list[0])?.id ?? null);
    setStatus(done
      ? <span>Found {list.length === 1 ? '1 object' : list.length + ' objects'}.{part ? ` ${part.name} was only partly found, so check its gaps before you continue.` : ''}</span>
      : <span>Stopped. Showing what was found so far.</span>);
  }, []);

  // detection progress, in place (rAF; state is set from the frame callback)
  useEffect(() => {
    if (phase !== 'running') return;
    const t0 = performance.now();
    let raf = 0;
    let painted = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / RUN_MS);
      if (p >= 1) { finish(true); return; }
      if (now - painted >= 50) { painted = now; setProg(p); } // about 20 updates a second is enough for the bar
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, runKey, finish]);

  /** The panel's status line; `pill` also shows a short plain version over the frame for 3.5 s (a frame action's result). */
  const say = (node: ReactNode, pill?: string, undo?: boolean) => {
    setStatus(node);
    window.clearTimeout(flashT.current);
    if (pill) { const k = nextKey(); setFlash({ k, text: pill, undo }); flashT.current = window.setTimeout(() => setFlash(f => (f?.k === k ? null : f)), MSG_MS); }
    else setFlash(null);
  };

  /* ---------- history (round 17 R6): add, remove, remove from here, rename, add by name ---------- */
  const setH = (h: { past: Hist[]; fut: Hist[] }) => { histRef.current = h; setHist(h); };
  const record = (e: Hist) => setH({ past: [...histRef.current.past, e], fut: [] });
  const setList = (list: DetObj[], pick: number | null) => {
    leavingRef.current = []; setLeaving([]);
    objsRef.current = list; setObjs(list);
    setSel(pick != null && list.some(o => o.id === pick) ? pick : null);
  };
  const doUndo = () => {
    if (phaseRef.current !== 'ready' || scanRef.current) return;
    const h = histRef.current, e = h.past[h.past.length - 1];
    if (!e) return;
    setH({ past: h.past.slice(0, -1), fut: [...h.fut, e] });
    setList(e.before, e.sel);
    say(<span>{e.undoMsg}.</span>, e.undoMsg);
  };
  const doRedo = () => {
    if (phaseRef.current !== 'ready' || scanRef.current) return;
    const h = histRef.current, e = h.fut[h.fut.length - 1];
    if (!e) return;
    setH({ past: [...h.past, e], fut: h.fut.slice(0, -1) });
    setList(e.after, e.sel);
    say(<span>{e.redoMsg}.</span>, e.redoMsg, true);
  };
  const undoE = hist.past[hist.past.length - 1], redoE = hist.fut[hist.fut.length - 1];
  const clearDraft = useCallback(() => { draftRef.current = []; setDraft([]); drag.current = null; }, []);
  // switching tools or modes drops a half-drawn shape; choosing the tool that is on turns it off (no tool, round 16 R7)
  const chooseMode = (m: Mode) => { clearDraft(); setFlash(null); setMode(m === mode ? 'none' : m); };
  const chooseTool = (k: Tool) => { if (k !== tool) clearDraft(); setTool(k); };

  /* ---------- add by name: a short detection over the frame ---------- */
  const endScan = (keep: boolean) => {
    window.clearTimeout(scanTimer.current);
    setScan(null);
    setObjs(list => (keep ? list.map(o => (o.pending ? { ...o, pending: false, fresh: false } : o)) : list.filter(o => !o.pending)));
  };
  const cancelScan = (word: string) => { endScan(false); say(<span>Stopped looking for {word}. Nothing was added.</span>); };

  const run = () => {
    if (scan) endScan(false);
    clearDraft();
    // nothing left to look for (every object removed): start again from the clip's objects
    if (objs.length === 0 && !notYet.current.length) setObjs(initial(current?.objects.length ? current.objects : makeObjects([null, null, null, null, null])));
    else if (notYet.current.length) { const back = notYet.current; setObjs(list => [...list, ...back].sort((a, b) => a.id - b.id)); }
    notYet.current = [];
    setH({ past: [], fut: [] }); // Detect again starts the list over, so the old history no longer fits it
    setPhase('running'); setRunKey(k => k + 1); setProg(0); setSel(null); setStatus(null); setMode('pick');
  };
  // Stop detecting asks first (R8), like Render's Cancel: Escape or "Keep detecting" carries on (StopConfirm)
  const askStop = () => setConfirming(true);
  const keep = useCallback(() => { setConfirming(false); requestAnimationFrame(() => stopBtn.current?.focus()); }, []);
  // Stop keeps only what was found so far (the "Found so far" chips), as its status says
  const stop = () => {
    const kept = objs.filter(o => prog >= firstSeen(o));
    notYet.current = objs.filter(o => !kept.includes(o));
    objsRef.current = kept; setObjs(kept); setH({ past: [], fut: [] });
    focusGo.current = true; finish(false);
  };
  // after the ready view is committed (no longer inert), focus Continue if Stop or a finish-during-confirm asked for it
  useEffect(() => {
    if (phase !== 'ready' || !focusGo.current) return;
    // the ready view fades in (visibility transition), so it may not take focus on the first try: retry for up to
    // ~0.5 s. The request is cleared only once it lands (or gives up), so an effect re-run (StrictMode) retries too.
    let id = 0, tries = 0;
    const tryFocus = () => {
      const g = document.getElementById('goBtn');
      g?.focus({ preventScroll: true });
      if (document.activeElement === g || ++tries > 8) { focusGo.current = false; return; }
      id = window.setTimeout(tryFocus, 60);
    };
    tryFocus();
    return () => window.clearTimeout(id);
  }, [phase]);

  // the selected row stays in view inside the list (a selection made on the frame or by add by name)
  useEffect(() => {
    const box = listRef.current, row = box?.querySelector('.orow.sel');
    if (!box || !row || box.scrollHeight <= box.clientHeight) return;
    const b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
    if (r.top < b.top) box.scrollTop -= b.top - r.top;
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
  }, [sel]);
  // edge fades on the list, as in Colorize: only on the side(s) with more rows to scroll to
  useEffect(() => {
    const box = listRef.current;
    if (!box) return;
    const mark = () => {
      const t = box.scrollTop > 1, b = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
      const f = (t ? 't' : '') + (b ? 'b' : '');
      if (f) box.dataset.fade = f; else delete box.dataset.fade;
    };
    mark();
    const ro = new ResizeObserver(mark);
    ro.observe(box);
    if (box.firstElementChild) ro.observe(box.firstElementChild);
    box.addEventListener('scroll', mark, { passive: true });
    return () => { ro.disconnect(); box.removeEventListener('scroll', mark); };
  }, []);

  const toLanesEnd = () => requestAnimationFrame(() => { const l = lanesBox.current?.querySelector('.lanes'); if (l) l.scrollTop = l.scrollHeight; });
  /** Remove: the whole object leaves the frame and the list (it fades out first), and Undo brings it back. */
  const remove = (id: number) => {
    const before = objsRef.current, o = before.find(x => x.id === id);
    if (!o || o.pending || leavingRef.current.includes(id)) return;
    const after = before.filter(x => x.id !== id);
    record({ label: 'remove ' + o.name, before, after, sel: id, undoMsg: `${o.name} is back`, redoMsg: `Removed ${o.name}` });
    if (sel === id) setSel(null);
    say(<span>Removed {o.name}.</span>, `Removed ${o.name}`, true);
    if (prefersReducedMotion()) { objsRef.current = after; setObjs(after); return; }
    leavingRef.current = [...leavingRef.current, id]; setLeaving(leavingRef.current);
    timers.current.push(window.setTimeout(() => {
      if (!leavingRef.current.includes(id)) return; // an Undo got there first
      leavingRef.current = leavingRef.current.filter(x => x !== id); setLeaving(leavingRef.current);
      setObjs(list => { const next = list.filter(x => x.id !== id); objsRef.current = next; return next; });
    }, FADE_MS));
  };
  const jumpGap = useCallback((id: number, g: Gap) => { clearDraft(); setSel(id); setHead(g[0] + Math.min(.01, (g[1] - g[0]) / 2)); setMode('add'); }, [clearDraft]);
  const rename = (id: number, name: string) => {
    const before = objsRef.current, o = before.find(x => x.id === id);
    const next = [...name.trim()].slice(0, LIMITS.label).join('') || (o?.name ?? '');
    if (!o || next === o.name) return;
    const after = before.map(x => (x.id === id ? { ...x, name: next } : x));
    objsRef.current = after; setObjs(after);
    record({ label: `rename ${o.name}`, before, after, sel: id, undoMsg: `${next} is called ${o.name} again`, redoMsg: `${o.name} is called ${next}` });
  };

  const dot = (x: number, y: number, add: boolean) => {
    const k = nextKey();
    setDots(d => [...d, { k, x, y, add }]);
    timers.current.push(window.setTimeout(() => setDots(d => d.filter(q => q.k !== k)), 1900));
  };

  /* ---------- the frame tools ---------- */
  /** Replace one object by an edited copy of itself, as one history step. */
  const editOne = (next: DetObj, label: string, undoMsg: string, redoMsg: string) => {
    const before = objsRef.current, after = before.map(x => (x.id === next.id ? next : x));
    objsRef.current = after; setObjs(after);
    record({ label, before, after, sel: next.id, undoMsg, redoMsg });
  };
  /** + Add area on an object that is already marked: fill its gap at this frame, or the part it was missing. */
  const fixObject = (o: DetObj) => {
    setSel(o.id);
    const g = inGap(o, head);
    if (g) {
      const next = { ...o, gaps: o.gaps.filter(x => x !== g) };
      editOne(next, `fill the gap in ${o.name}`, `${o.name} has its gap again`, `Added ${o.name} back here`);
      say(<span>Added {o.name} back from {fmt(g[0] * DUR)} to {fmt(g[1] * DUR)}. Now found in {pct(next)}% of frames.</span>, `Added ${o.name} back here`, true);
    } else if (o.partial) {
      editOne({ ...o, partial: 0 }, `add the rest of ${o.name}`, `${o.name} is partly found again`, `Added the rest of ${o.name}`);
      say(<span>Added the rest of {o.name}. The fix carries through the clip.</span>, `Added the rest of ${o.name}`, true);
    } else say(<span>{o.name} is already found on this frame, edges and all.</span>, `${o.name} is already found on this frame`);
  };
  const addOne = (o: DetObj) => {
    const before = objsRef.current, after = [...before, o];
    objsRef.current = after; setObjs(after); setSel(o.id);
    record({ label: 'add ' + o.name, before, after, sel: o.id, undoMsg: `Removed ${o.name}`, redoMsg: `Added ${o.name}` });
  };
  /** Mark a region of the scene as a new object (or reach the object that already marks it). */
  const addRegion = (r: Region, how: 'click' | 'snap') => {
    const have = objs.find(o => o.shape.kind === 'region' && o.shape.id === r.id);
    if (have) {
      if (mode === 'add') { fixObject(have); return; }
      setSel(have.id); say(<span>{have.name} is already marked, so it’s selected.</span>); return;
    }
    const id = nextId.current++;
    // marked on this frame, so it is found here even where the clip's tracking would have lost it
    const gaps = r.gaps.filter(g => !(head >= g[0] && head < g[1])).map(g => [...g] as Gap);
    addOne({ id, name: r.label, box: [...r.box] as Box, shape: { kind: 'region', id: r.id }, gaps, color: null, fresh: true });
    say(<span>Added {r.label}. {how === 'snap' ? 'Your shape snapped to its edges.' : 'MoodPlay found its edges.'}</span>, `Added ${r.label}`, true);
    toLanesEnd();
  };
  const addCustom = (pts: number[]) => {
    const used = new Set(objs.map(o => o.name));
    let k = 1;
    while (used.has('Area ' + k)) k++;
    const id = nextId.current++, shape: Shape = { kind: 'poly', pts }, name = 'Area ' + k;
    addOne({ id, name, box: shapeBox(shape), shape, gaps: [], color: null, fresh: true });
    say(<span>Added {name} with the shape you drew. Rename it so you can find it later.</span>, `Added ${name}`, true);
    toLanesEnd();
  };
  /** A drawn rectangle or free shape: snap to the thing it mostly covers, or keep it as drawn. */
  const finishShape = (raw: number[]) => {
    const pts = boundPoly(raw);
    const m = pts ? maskOf({ kind: 'poly', pts }) : null;
    if (!pts || !m || areaOf(m) < 3) { say(<span>That shape is too small to mark. Draw a larger one.</span>, 'That shape is too small. Draw a larger one'); return; }
    const best = snapRegion(m);
    if (best && best.score >= SNAP) addRegion(best.region, 'snap');
    else addCustom(pts);
  };
  /** "Remove from here" (the row's ⋯ menu): take an object out of the frames around the playhead (about a second). */
  const removeFromHere = (o: DetObj) => {
    setSel(o.id);
    const a = Math.max(0, head - 1 / 24), b = Math.min(1, head + 1 / 24);
    let lo = a, hi = b;
    const rest = o.gaps.filter(g => { if (g[1] < a || g[0] > b) return true; lo = Math.min(lo, g[0]); hi = Math.max(hi, g[1]); return false; });
    const next = { ...o, gaps: [...rest, [lo, hi] as Gap].sort((x, y) => x[0] - y[0]) };
    const span = `from ${fmt(lo * DUR)} to ${fmt(hi * DUR)}`;
    editOne(next, `remove ${o.name} from here`, `${o.name} is back ${span}`, `Removed ${o.name} ${span}`);
    say(<span>Removed {o.name} {span}. Its lane shows the gap.</span>, `Removed ${o.name} ${span}`, true);
  };
  const nothingToRemove = () => say(<span>Nothing to remove there. Click an object, or drag across part of one.</span>, 'Nothing to remove there. Click an object, or drag across one');
  /** Remove with a dragged box: the selected object when the box covers it (at least half as much as any other),
   *  else the object it covers most; nothing covered, nothing changes. */
  const removeDrawn = (raw: number[]) => {
    const pts = boundPoly(raw), m = pts ? maskOf({ kind: 'poly', pts }) : null;
    if (!m || areaOf(m) < 3) { nothingToRemove(); return; }
    const cover = (o: DetObj) => { const om = maskOf(o.shape); let n = 0; for (let i = 0; i < m.length; i++) n += m[i] & om[i]; return n; };
    const scored = objs.filter(o => !o.pending && !leaving.includes(o.id)).map(o => ({ o, n: cover(o) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
    if (!scored.length) { nothingToRemove(); return; }
    const mine = scored.find(x => x.o.id === sel);
    remove((mine && mine.n * 2 >= scored[0].n ? mine.o : scored[0].o).id);
  };
  const background = (r: Region | null) => say(<span>{r ? `That’s the ${r.label.toLowerCase()}, which stays in the background.` : 'Nothing to mark there.'} To mark part of it, choose Add, then Box or Free shape.</span>,
    r ? `That’s the ${r.label.toLowerCase()}, which stays in the background` : 'Nothing to mark there');

  /** A click or tap on the frame at scene point (x, y); px/py = frame pixels, for the feedback dot. */
  const tapAt = (x: number, y: number, px: number, py: number) => {
    const selObj = objs.find(o => o.id === sel) ?? null;
    if (mode === 'sub') {
      // the object under the click: the selected one when the click is on it, else whichever is there (no selection
      // needed, round 16 R3)
      const here = objs.filter(q => !q.pending && !leaving.includes(q.id));
      const o = selObj && !selObj.pending && !leaving.includes(selObj.id) && inShape(selObj.shape, x, y) ? selObj : hitObject(here, x, y);
      if (!o) { nothingToRemove(); return; }
      dot(px, py, false); remove(o.id);
      return;
    }
    const o = hitObject(objs.filter(q => !leaving.includes(q.id)), x, y);
    if (o) {
      if (mode === 'add') { dot(px, py, true); fixObject(o); } else setSel(o.id);
      return;
    }
    if (mode === 'none') { say(<span>Nothing is marked there. Choose Select or Add to mark it.</span>, 'Nothing is marked there. Pick a tool to mark it'); return; }
    const r = hitRegion(x, y);
    if (r?.detectable) addRegion(r, 'click');
    else background(r);
  };

  const toScene = (e: { clientX: number; clientY: number }) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 2100, y: ((e.clientY - r.top) / r.height) * 900, px: e.clientX - r.left, py: e.clientY - r.top, ppu: r.width / 2100 };
  };
  const ringPx = (touch: boolean) => (touch ? 22 : 14); // the closing target: at least 28 px across, larger for fingers
  const closeDraft = () => {
    const pts = draftRef.current;
    if (pts.length < 6) return;
    const k = nextKey();
    setClosing({ k, pts });
    timers.current.push(window.setTimeout(() => setClosing(c => (c?.k === k ? null : c)), 240));
    clearDraft();
    finishShape(pts);
  };
  const pushPoint = (x: number, y: number) => { draftRef.current = [...draftRef.current, Math.round(x), Math.round(y)]; setDraft(draftRef.current); };
  const busy = running || !!scan;

  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (busy || !e.isPrimary || e.button !== 0 || (e.target as Element).closest('.tools, .shapes')) return;
    if (drag.current) return; // a second finger while drawing is ignored
    const p = toScene(e);
    drag.current = { id: e.pointerId, x0: p.x, y0: p.y, cx: e.clientX, cy: e.clientY, moved: false, touch: e.pointerType === 'touch' };
    if (drawing || mode === 'sub') { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (busy) return;
    const p = toScene(e), d = drag.current;
    if (d && d.id === e.pointerId && !d.moved && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > 6) d.moved = true;
    // track phase: the live rectangle and the line to the pointer follow 1:1, written straight to the SVG (no re-render)
    if (boxing && d?.moved && liveRect.current) {
      const r = liveRect.current;
      r.setAttribute('x', String(Math.min(d.x0, p.x))); r.setAttribute('y', String(Math.min(d.y0, p.y)));
      r.setAttribute('width', String(Math.abs(p.x - d.x0))); r.setAttribute('height', String(Math.abs(p.y - d.y0)));
      r.style.display = '';
    }
    if (mode === 'add' && tool === 'free') {
      const pts = draftRef.current;
      if (liveLine.current && pts.length) {
        liveLine.current.setAttribute('x2', String(p.x)); liveLine.current.setAttribute('y2', String(p.y));
        liveLine.current.style.display = '';
      }
      // pressing and dragging traces the edge: a point every ~24 scene units along the way
      if (d?.moved && d.id === e.pointerId) {
        const lx = pts.length ? pts[pts.length - 2] : d.x0, ly = pts.length ? pts[pts.length - 1] : d.y0;
        if (!pts.length) pushPoint(d.x0, d.y0);
        else if (Math.hypot(p.x - lx, p.y - ly) > 24 && pts.length < 4 * LIMITS.points) pushPoint(p.x, p.y);
      }
    }
    // hover (mouse and pen): the object under the pointer, or the unmarked thing a click would add
    if (!drawing && e.pointerType !== 'touch') {
      const o = hitObject(objs.filter(q => !leaving.includes(q.id)), p.x, p.y);
      const r = o || mode === 'sub' || mode === 'none' ? null : hitRegion(p.x, p.y);
      const next = { obj: o?.id ?? null, region: r?.detectable ? r.id : null };
      if (next.obj !== hover.obj || next.region !== hover.region) { setHover(next); if (next.obj != null) setLastLbl(next.obj); }
    }
  };
  const onUp = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (busy) return;
    const p = toScene(e);
    if (mode === 'sub' && d.moved) {
      if (liveRect.current) liveRect.current.style.display = 'none';
      removeDrawn([Math.min(d.x0, p.x), Math.min(d.y0, p.y), Math.max(d.x0, p.x), Math.min(d.y0, p.y), Math.max(d.x0, p.x), Math.max(d.y0, p.y), Math.min(d.x0, p.x), Math.max(d.y0, p.y)]);
      return;
    }
    if (mode === 'add' && tool === 'rect') {
      if (liveRect.current) liveRect.current.style.display = 'none';
      if (!d.moved) { say(<span>Drag across the frame to draw a rectangle.</span>); return; }
      const x0 = Math.min(d.x0, p.x), y0 = Math.min(d.y0, p.y), x1 = Math.max(d.x0, p.x), y1 = Math.max(d.y0, p.y);
      finishShape([x0, y0, x1, y0, x1, y1, x0, y1]);
      return;
    }
    if (mode === 'add' && tool === 'free') {
      const pts = draftRef.current;
      // releasing on the first point closes the shape (it needs at least three points)
      if (pts.length >= 6 && Math.hypot(p.x - pts[0], p.y - pts[1]) * p.ppu <= ringPx(d.touch)) { closeDraft(); return; }
      if (!d.moved || Math.hypot(p.x - pts[pts.length - 2], p.y - pts[pts.length - 1]) > 4) pushPoint(p.x, p.y);
      return;
    }
    if (d.moved) return; // a drag in Select or Auto is not a click
    tapAt(p.x, p.y, p.px, p.py);
  };
  const onCancel = () => { drag.current = null; if (liveRect.current) liveRect.current.style.display = 'none'; };
  const onLeave = () => { if (hover.obj != null || hover.region != null) setHover({ obj: null, region: null }); if (liveLine.current) liveLine.current.style.display = 'none'; };


  /** Keyboard on an object's outline button (pointer clicks go to the frame): the current tool on that object. */
  const keyObject = (o: DetObj) => {
    if (mode === 'add') fixObject(o);
    else if (mode === 'sub') remove(o.id);
    else setSel(o.id);
  };

  /* ---------- add by name ---------- */
  const addByName = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (scan || running) return;
    const input = e.currentTarget.elements.namedItem('addIn') as HTMLInputElement;
    const v = input.value.trim();
    if (!v) return;
    const word = [...v].slice(0, 60).join(''); // echoed in the status; objects take the found region's own name
    const found = findRegions(v);
    const marked = found.map(r => objs.find(o => o.shape.kind === 'region' && o.shape.id === r.id)).filter((o): o is DetObj => !!o);
    const fresh = found.filter(r => !objs.some(o => o.shape.kind === 'region' && o.shape.id === r.id));
    // nothing new to find, but the name is already on the list (an area you drew, an object you renamed): select it
    const named = fresh.length ? [] : objs.filter(o => !o.pending && norm(o.name) === norm(v));
    if (named.length) {
      setSel(named[0].id); input.value = '';
      say(<span>{named.length === 1 ? `${named[0].name} is already marked, so it’s selected.` : `${named.length} objects are called ${named[0].name}. The first one is selected.`}</span>);
      return;
    }
    if (found.length && !fresh.length) {
      setSel(marked[0].id);
      say(<span>{marked.length === 1 ? `${marked[0].name} is already marked, so it’s selected.` : `${listNames(marked.map(o => o.name))} are already marked. ${marked[0].name} is selected.`}</span>);
      return;
    }
    const added: DetObj[] = fresh.map(r => ({ id: nextId.current++, name: r.label, box: [...r.box] as Box, shape: { kind: 'region', id: r.id }, gaps: r.gaps.map(g => [...g] as Gap), color: null, pending: true }));
    input.value = '';
    const report = (cur: DetObj[]) => {
      if (!added.length) { say(<span>No {word} found in this clip. Try another name or add the area yourself.</span>); return; }
      const kind = fresh[0].kind, noun = KIND_NOUN[kind][added.length === 1 ? 0 : 1];
      const ids = added.map(o => o.id);
      setSel(ids[0]); toLanesEnd();
      const before = cur.filter(o => !ids.includes(o.id)), after = cur.map(o => (ids.includes(o.id) ? { ...o, pending: false, fresh: false } : o));
      const what = added.length === 1 ? added[0].name : `${added.length} ${noun}`;
      record({ label: 'add ' + what, before, after, sel: ids[0], undoMsg: `Removed ${what}`, redoMsg: `Added ${what}` });
      say(<span>
        {added.length === 1 ? `Found ${added[0].name}.` : `Found ${wordLower(added.length)} ${noun}: ${listNames(added.map(o => o.name))}.`}
        {marked.length ? ` ${listNames(marked.map(o => o.name))} ${marked.length === 1 ? 'was' : 'were'} already marked.` : ''}
      </span>, `Added ${what}`, true);
    };
    if (prefersReducedMotion()) { // no scan to watch: the result is there at once
      const settledNow = [...objsRef.current, ...added.map(o => ({ ...o, pending: false }))];
      objsRef.current = settledNow; setObjs(settledNow);
      report(settledNow);
      return;
    }
    const key = nextKey();
    setObjs(list => [...list, ...added]);
    if (added.length) { setSel(added[0].id); toLanesEnd(); }
    setScan({ key, word });
    say(<span>Looking for {word} in every frame… <button className="lnk" type="button" onClick={() => cancelScan(word)}>Cancel</button></span>);
    window.clearTimeout(scanTimer.current);
    scanTimer.current = window.setTimeout(() => { const cur = objsRef.current; endScan(true); report(cur); }, SCAN_MS);
  };

  // keys: Escape drops a half-drawn shape (or leaves + / −), Enter closes a free shape, Backspace removes its last point
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const drafting = draftRef.current.length > 0;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
        e.preventDefault();
        if (k === 'y' || e.shiftKey) doRedo(); else doUndo();
        return;
      }
      if (e.key === 'Escape' && menuRef.current) { setMenu(null); document.querySelector<HTMLElement>('.sp-detect .rowmore[aria-expanded=true]')?.focus(); return; }
      if (e.key === 'Escape') {
        // a showing tool tooltip hides too (WCAG 1.4.13), until the pointer or focus leaves its button
        document.querySelectorAll<HTMLElement>('.sp-detect .drail button').forEach(b => { if (b === document.activeElement || b.matches(':hover')) b.dataset.tipoff = ''; });
        if (drafting) { e.preventDefault(); clearDraft(); } else { setMode('none'); setFlash(null); }
      }
      else if (e.key === 'Enter' && drafting && !onControl(e.target) && mode === 'add' && tool === 'free' && draftRef.current.length >= 6) { e.preventDefault(); closeDraft(); }
      else if (e.key === 'Backspace' && drafting) { e.preventDefault(); draftRef.current = draftRef.current.slice(0, -2); setDraft(draftRef.current); }
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // leaving Detect any other way (step rail, Home, Back) keeps what was marked, as Continue does; only real
  // changes are saved (so a visit that changes nothing doesn't move the project up the list), never mid-detection
  const leave = useRef({ ready: !auto, saved: current?.objects ?? [], save: setObjects });
  useEffect(() => { leave.current.ready = phase === 'ready'; leave.current.save = setObjects; }, [phase, setObjects]);
  useEffect(() => () => {
    const l = leave.current, next = toSceneObjects(objsRef.current);
    if (l.ready && JSON.stringify(next) !== JSON.stringify(l.saved.map(o => ({ id: o.id, label: o.label, color: o.color, box: o.box, shape: o.shape })))) l.save(next);
  }, []);
  const toColorize = () => {
    const next = toSceneObjects(objs);
    leave.current.saved = next;
    setObjects(next);
    if (current && current.step < 3) dispatch({ type: 'setStep', step: 3 });
    go('colorize');
  };

  const onToolKey = (e: RKeyboardEvent<HTMLButtonElement>) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = (TOOLS.findIndex(x => x.k === tool) + d + TOOLS.length) % TOOLS.length;
    chooseTool(TOOLS[i].k);
    (e.currentTarget.parentElement?.children[i] as HTMLElement | undefined)?.focus();
  };

  const menuObj = menu ? objs.find(o => o.id === menu.id) ?? null : null;
  /** A row's ⋯ menu opens under its button (or above it near the bottom of the window), as a fixed layer so the list's scroll never clips it. */
  const openMenu = (id: number, btn: HTMLElement) => {
    if (menuRef.current?.id === id) { setMenu(null); return; }
    const r = btn.getBoundingClientRect(), up = r.bottom + 96 > window.innerHeight;
    setMenu({ id, x: Math.max(8, Math.min(window.innerWidth - 208, r.right - 200)), y: up ? window.innerHeight - r.top + 4 : r.bottom + 4, up });
  };
  const onMenuKey = (e: RKeyboardEvent<HTMLElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')], i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
    else if (e.key === 'Tab') setMenu(null);
  };
  // the menu closes on any press outside it, on a scroll or a resize; it opens with its first item focused
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const down = (e: PointerEvent) => { if (!(e.target as Element).closest('.rmenu, .rowmore')) close(); };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('resize', close);
    const box = listRef.current, top0 = box?.scrollTop ?? 0;
    const moved = () => { if (box && box.scrollTop !== top0) close(); }; // only a real scroll closes it
    box?.addEventListener('scroll', moved, { passive: true });
    document.querySelector<HTMLElement>('.rmenu [role=menuitem]')?.focus();
    return () => { document.removeEventListener('pointerdown', down, true); window.removeEventListener('resize', close); box?.removeEventListener('scroll', moved); };
  }, [menu?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const selObj = objs.find(o => o.id === sel) ?? null;
  // phones and tablets tap, mice click: the one hint shown on a phone says the right verb
  const coarse = typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const hint = (() => {
    if (mode === 'add' && tool === 'rect') return 'Drag a box around the area. It snaps to the edges of what it mostly covers';
    if (mode === 'add' && tool === 'free') return draft.length >= 6 ? (coarse ? 'Tap the first point to close the shape' : 'Click the first point or press Enter to close the shape') : `${coarse ? 'Tap' : 'Click'} around its edges, point by point. ${coarse ? 'Tap' : 'Click'} the first point to close`;
    if (mode === 'add') return selObj && inGap(selObj, head) ? `Click ${selObj.name} on the frame to add it back here` : 'Click an object. MoodPlay finds its edges and adds it';
    if (mode === 'sub') return `${coarse ? 'Tap' : 'Click'} an object to remove it. Esc to stop`;
    if (mode === 'none') return `Pick a tool to fix objects. ${coarse ? 'Tapping' : 'Clicking'} an object selects it`;
    if (!selObj) return 'Click an object to select it, or click something unmarked to add it';
    if (selObj.partial && !inGap(selObj, head)) return `${selObj.name} is partly found. Choose Add, then click the missing part`;
    if (inGap(selObj, head)) return `${selObj.name} isn’t found on this frame. Choose Add, then click it`;
    return 'Click an object to select it. Add marks more, Remove takes one out';
  })();
  /* the hover label (round 16 R7): "<name> · N% found" over the object under the pointer or whose number has focus. It
     sits above the object's top-left corner (its top-right when the object is in the right half), kept inside the
     frame (cqw = the frame's width; 1 scene unit = 1/21 cqw). Its hide waits 80 ms (CSS), so passing between two
     objects never blinks it. */
  const lblId = running || scan || drawing ? null : hover.obj ?? focusObj;
  const lblObj = objs.find(o => o.id === (lblId ?? lastLbl) && !o.pending) ?? null;
  const lbl = lblObj ? (() => {
    const b = shapeBox(lblObj.shape), right = (b[0] + b[2]) / 2 > 1050, top = `max(4px, calc(${b[1] / 21}cqw - 44px))`;
    const edge = right ? `max(4px, ${(2100 - b[2]) / 21}cqw)` : `max(4px, calc(${b[0] / 21}cqw - 12px))`;
    const style: CSSProperties = right ? { right: edge, top, maxWidth: `calc(100cqw - ${edge} - 4px)` } : { left: edge, top, maxWidth: `calc(100cqw - ${edge} - 4px)` };
    return { name: lblObj.name, pct: pct(lblObj), right, style };
  })() : null;
  const lblOn = lblId != null && !!lbl;
  const tipBack = (e: { currentTarget: HTMLElement }) => { delete e.currentTarget.dataset.tipoff; };
  const p100 = Math.round(prog * 100), f = Math.min(FRAMES, Math.floor(prog * FRAMES) + 1), left = Math.ceil((1 - prog) * 70);
  const seen = (o: DetObj) => !running || prog >= firstSeen(o);
  const cand = hover.region && !drawing ? REGION[hover.region] : null;

  /* one outline per object: the region's exact shape, minus whatever stands in front of it */
  const outline = (o: DetObj) => {
    const found = !inGap(o, t) && seen(o) && !leaving.includes(o.id), isSel = o.id === sel, d = shapePath(o.shape), r = regionOf(o);
    const cls = 'oshape' + (isSel ? ' sel' : '') + (found ? '' : ' gone') + (hover.obj === o.id && !isSel ? ' hov' : '') + (o.fresh ? ' fresh' : '');
    const body = (clip?: string) => (
      <g clipPath={clip}>
        <path className="tint" d={d} /><path className="under" d={d} /><path className="edge" d={d} />
      </g>
    );
    return (
      <g key={o.id} className={cls} mask={r ? maskFor(r.id) : undefined}>
        {o.partial ? <>
          {body(`url(#dp-${o.id}-a)`)}
          <g clipPath={`url(#dp-${o.id}-b)`} className="miss"><path d={d} /></g>
        </> : body()}
      </g>
    );
  };
  const partialDefs = objs.filter(o => o.partial).map(o => {
    const y = shapeBox(o.shape)[1] + (o.partial ?? 0);
    return [
      <clipPath key={o.id + 'a'} id={`dp-${o.id}-a`}><rect x="0" y="0" width="2100" height={y} /></clipPath>,
      <clipPath key={o.id + 'b'} id={`dp-${o.id}-b`}><rect x="0" y={y} width="2100" height={900 - y} /></clipPath>,
    ];
  });
  const settled = objs.filter(o => !o.pending), pendingObjs = objs.filter(o => o.pending);
  const start = draft.length ? { x: draft[0], y: draft[1] } : null;

  return (
    <>
      <TopBar kind="step" step={2} reached={reachedFor(current, 2)} />
      <main className="sp sp-detect" data-state={running ? 'running' : 'ready'} style={{ '--scan': SCAN_MS + 'ms' } as CSSProperties}>
        <section className="sp-stage" aria-label="Frame and tracking">
          <div className="viewer dviewer" data-tour="tut_frame_tools">
            {/* the tool rail on the frame's left edge (round 16 R5, round 17 R1): Select, Add (with its Auto / Box / Free group
                underneath while Add is on) and Remove as equal tiles, then a divider and Undo / Redo. The wrappers are
                display:contents, so on a phone the whole rail is one wrapping row. */}
            <div className="drail">
              <div className="tools" role="toolbar" aria-label="Frame tools" aria-orientation="vertical">
                <button type="button" aria-pressed={mode === 'pick'} onClick={() => chooseMode('pick')} aria-label="Select or add" onMouseLeave={tipBack} onBlur={tipBack}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 3l14 8-6 2-2 6z" /></svg><span className="sl" aria-hidden="true">Select</span><span className="tt" aria-hidden="true">Select or add</span></button>
                <button type="button" aria-pressed={mode === 'add'} onClick={() => chooseMode('add')} aria-label="Add area" onMouseLeave={tipBack} onBlur={tipBack}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg><span className="sl" aria-hidden="true">Add</span><span className="tt" aria-hidden="true">Add area</span></button>
                {mode === 'add' ? (
                  <div className="shapes" role="radiogroup" aria-label="Area shape">
                    {TOOLS.map(x => (
                      <button key={x.k} type="button" role="radio" aria-checked={tool === x.k} tabIndex={tool === x.k ? 0 : -1} aria-label={x.label}
                        aria-describedby={x.k === 'free' ? 'freeNote' : undefined} onClick={() => chooseTool(x.k)} onKeyDown={onToolKey} onMouseLeave={tipBack} onBlur={tipBack}>
                        <span className="sl" aria-hidden="true">{x.short}</span><span className="tt" aria-hidden="true">{x.label}</span>
                      </button>
                    ))}
                    <span id="freeNote" className="sr">Free shape needs a mouse, pen or touch. With a keyboard, use Auto on an object’s outline, or add an object by name.</span>
                  </div>
                ) : null}
                <button type="button" className="rmtool" aria-pressed={mode === 'sub'} onClick={() => chooseMode('sub')} aria-label="Remove object" onMouseLeave={tipBack} onBlur={tipBack}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg><span className="sl" aria-hidden="true">Remove</span><span className="tt" aria-hidden="true">Remove object</span></button>
              </div>
              <div className="sep" aria-hidden="true" />
              <div className="hist" role="group" aria-label="History">
                <button type="button" disabled={!undoE || running || !!scan} onClick={doUndo} aria-label={undoE ? 'Undo: ' + undoE.label : 'Nothing to undo'} onMouseLeave={tipBack} onBlur={tipBack}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5" /><path d="M4 9h11a5 5 0 010 10h-3" /></svg><span className="sl" aria-hidden="true">Undo</span><span className="tt" aria-hidden="true">{undoE ? 'Undo: ' + undoE.label : 'Nothing to undo'}</span></button>
                <button type="button" disabled={!redoE || running || !!scan} onClick={doRedo} aria-label={redoE ? 'Redo: ' + redoE.label : 'Nothing to redo'} onMouseLeave={tipBack} onBlur={tipBack}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 14l5-5-5-5" /><path d="M20 9H9a5 5 0 000 10h3" /></svg><span className="sl" aria-hidden="true">Redo</span><span className="tt" aria-hidden="true">{redoE ? 'Redo: ' + redoE.label : 'Nothing to redo'}</span></button>
              </div>
            </div>
            {/* the direction pill, in a thin band above the picture so it never covers it (round 16 R7) */}
            <div className="dband">
              <div className={'vhint' + (drawing ? ' drawhint' : '') + (flash ? ' said' : '')} aria-live="polite" data-tour="tut_msg">
                {flash ? <span key={flash.k} className="vsaid"><span aria-hidden="true">{flash.text}</span>{flash.undo && undoE ? <button type="button" className="vundo" onClick={doUndo} aria-label={'Undo: ' + undoE.label}>Undo</button> : null}</span> : hint}
              </div>
            </div>
            <div className="dcell">
            <div ref={frame} className={'dframe' + (drawing || boxing ? ' drawing' : '') + (cand || hover.obj != null ? ' over' : '')} id="frame"
              onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onPointerLeave={onLeave}>
              <Scene variant="gray" videoSrc={current?.videoSrc} />
              <svg className="oshapes" viewBox="0 0 2100 900" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <defs><FrontMasks prefix="dm" />{partialDefs}
                  <pattern id="dhatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="5" height="14" fill="rgba(200,50,107,.45)" /></pattern>
                </defs>
                {cand ? <g className="cand" mask={maskFor(cand.id)}><path d={cand.d} /></g> : null}
                {settled.map(outline)}
                {closing ? <polygon key={closing.k} className="closing" points={closing.pts.join(' ')} /> : null}
                {draft.length ? <>
                  <polyline className="draft" points={draft.join(' ')} />
                  <line ref={liveLine} className="draft live" x1={draft[draft.length - 2]} y1={draft[draft.length - 1]} x2={draft[draft.length - 2]} y2={draft[draft.length - 1]} />
                </> : null}
                <rect ref={liveRect} className="draft box" style={{ display: 'none' }} />
              </svg>
              {scan ? <>
                <svg key={scan.key} className="oshapes scanning" viewBox="0 0 2100 900" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  {pendingObjs.map(outline)}
                </svg>
                <div className="sweepbox" aria-hidden="true"><div key={scan.key} className="sweep" /></div>
              </> : null}
              <div className="overlay">
                {objs.map(o => {
                  const found = !inGap(o, t) && seen(o) && !o.pending && !leaving.includes(o.id), b = shapeBox(o.shape), h = o.partial || b[3] - b[1], isSel = o.id === sel;
                  return (
                    <button key={o.id} type="button" tabIndex={running || o.pending || leaving.includes(o.id) ? -1 : 0}
                      className={'obox' + (isSel ? ' sel' : '') + (found ? '' : ' gone')}
                      style={{ left: P(b[0], 2100), top: P(b[1], 900), width: P(b[2] - b[0], 2100), height: P(h, 900) }}
                      aria-label={o.name + (o.partial ? ', partly found' : '') + `, found in ${pct(o)}% of frames` + (isSel ? ', selected' : '')}
                      onClick={() => keyObject(o)} onFocus={() => { setFocusObj(o.id); setLastLbl(o.id); }} onBlur={() => setFocusObj(f => (f === o.id ? null : f))}>
                      <span className={'obj' + (isSel ? ' sel' : '')} style={badgeAt(b)}>{o.id}</span>
                      {/* the tag reads to the badge's right, or to its left when the object sits in the frame's right half */}
                      {o.partial ? <span className={'tag' + (b[0] > 1050 ? ' l' : '')}>Partly found</span> : null}
                    </button>
                  );
                })}
              </div>
              {start ? <span className={'ring' + (draft.length >= 6 ? ' ready' : '')} style={{ left: P(start.x, 2100), top: P(start.y, 900) }} aria-hidden="true" /> : null}
              {dots.map(d => <span key={d.k} className={'ddot ' + (d.add ? 'add' : 'sub')} style={{ left: d.x, top: d.y }} aria-hidden="true">{d.add ? '+' : '−'}</span>)}
              <div className="scanline" aria-hidden="true" />
              <span className="chip runtag">Frame {n(f)} of {n(FRAMES)}</span>
              {lbl ? (
                <span className={'hovlbl' + (lblOn ? ' on' : '') + (lbl.right ? ' r' : '')} style={lbl.style} aria-hidden="true">
                  <b>{lbl.name}</b><span className="pc"> · {lbl.pct}% found</span>
                </span>
              ) : null}
            </div>
            </div>
          </div>

          <div className="timeline dtimeline" ref={lanesBox}>
            <ObjectLanes objs={objs} sel={sel} head={t} running={running} prog={prog} onScrub={setHead} onJump={jumpGap} />
          </div>
        </section>

        <aside className="sp-panel card" aria-label="Objects">
          <div className="views">
            <section className="v-ready" aria-label="Objects found" inert={running}>
              <div className="p-body">
                <div className="p-head"><div>
                  <h2>Objects<span className="count">{objs.length}</span></h2>
                  <p>Rename, remove or fix any object.</p>
                </div></div>
                <div role="status">{status && <div className="status">{status}</div>}</div>
                {/* only the list scrolls (round 16 R6, like Colorize's colour panel): Add an object by name and Continue stay in view */}
                <div className="oscroll" ref={listRef}>
                <ul className="olist">
                  {objs.map(o => {
                    const p = pct(o), low = p < 60, isSel = o.id === sel, b = shapeBox(o.shape);
                    const cx = (b[0] + b[2]) / 2, cy = (b[1] + (o.partial ? b[1] + o.partial : b[3])) / 2, s = Math.max(b[2] - b[0], b[3] - b[1]) * 1.15;
                    return (
                      <li key={o.id} className={'orow' + (isSel ? ' sel' : '') + (leaving.includes(o.id) ? ' leaving' : '')} onClick={e => { if (!(e.target as Element).closest('input,button')) setSel(o.id); }}>
                        <span className="obj">{o.id}</span>
                        <span className="crop" aria-hidden="true"><Scene variant="gray" viewBox={`${cx - s / 2} ${cy - s / 2} ${s} ${s}`} /></span>
                        <span style={{ minWidth: 0 }}>
                          <input className="oname" maxLength={LIMITS.label} defaultValue={o.name} aria-label={'Name of object ' + o.id} key={o.name}
                            onFocus={() => setSel(o.id)} onBlur={e => rename(o.id, e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                          <span className={'found' + (low && !o.pending ? ' low' : '')}>
                            {o.pending ? 'Looking for it…' : <>Found in {p}% of frames</>}
                          </span>
                        </span>
                        <button className="rm rowmore" type="button" aria-label={'More for ' + o.name} aria-haspopup="menu" aria-expanded={menu?.id === o.id} disabled={o.pending || leaving.includes(o.id)}
                          onClick={e => { e.stopPropagation(); openMenu(o.id, e.currentTarget); }}>
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" /></svg>
                        </button>
                        <button className="rm" type="button" aria-label={'Remove ' + o.name} disabled={o.pending || leaving.includes(o.id)} onClick={e => { e.stopPropagation(); remove(o.id); }}>
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                </div>
                <form className="addname" id="addForm" autoComplete="off" onSubmit={addByName} data-tour="tut_add_by_name">
                  <label htmlFor="addIn">Add an object by name</label>
                  <div className="addrow">
                    <input className="inp" id="addIn" name="addIn" maxLength={LIMITS.label} placeholder="For example: building, shop…" aria-describedby="addHelp" />
                    <button className="btn btn-line bsm" type="submit" aria-disabled={!!scan || undefined}>{scan ? 'Finding…' : 'Find'}</button>
                  </div>
                  <p className="help" id="addHelp">MoodPlay looks for it in every frame and marks each one it finds.</p>
                </form>
              </div>
              <div className="p-foot">
                <button className="btn btn-pink btn-lg" type="button" id="goBtn" onClick={toColorize} disabled={settled.length === 0} data-tour="btn_to_colorize">Continue to colorize</button>
                <p className="next">{objs.length === 0 && <>Add an object to continue, or </>}<button className="lnk quietlnk" type="button" onClick={run}>{objs.length === 0 ? 'detect again' : 'Detect again'}</button></p>
              </div>
            </section>

            <section className="v-run" aria-label="Detection running" inert={!running}>
              <div className="p-body">
                <div className="p-head"><div><h2>Finding objects</h2><p>You can watch it work on the frame and in the lanes.</p></div></div>
                <div className="prog">
                  <span className="sr" role="status">{running && p100 < 100 ? Math.floor(p100 / 25) * 25 + '% done' : ''}</span>
                  <div className="big">{p100}%</div>
                  <div className="bar"><i style={{ transform: `scaleX(${prog})` }} /></div>
                  <div className="sub">Frame {n(f)} of {n(FRAMES)}. {left > 59 ? 'About 1 minute left.' : 'About ' + Math.max(1, left) + ' seconds left.'}</div>
                </div>
                <ol className="dsteps">
                  <li className="done"><span className="ic">{CHECK}</span>Read the clip</li>
                  <li className={prog > .5 ? 'done' : 'now'}><span className="ic">{prog > .5 && CHECK}</span>Find people and objects</li>
                  <li className={prog > .5 ? 'now' : ''}><span className="ic" />Follow each one through the clip</li>
                </ol>
                <div>
                  <p className="help" style={{ marginBottom: 8 }}>Found so far</p>
                  <div className="soFar">
                    {running && objs.filter(o => prog >= firstSeen(o)).sort((a, b) => firstSeen(a) - firstSeen(b)).map(o => <span key={o.id} className="chip"><span className="obj">{o.id}</span>{o.name}</span>)}
                  </div>
                </div>
              </div>
              <div className="p-foot">
                {confirming ? (
                  <StopConfirm id="dcf-t" title="Stop detecting?" text="Objects found so far are kept. You can detect again any time."
                    keepLabel="Keep detecting" stopLabel="Stop" onKeep={keep} onStop={stop} />
                ) : (
                  <>
                    <button ref={stopBtn} className="btn btn-line btn-lg" type="button" onClick={askStop}>Stop detecting</button>
                    <p className="next">Next: check each object and fill any gaps</p>
                  </>
                )}
              </div>
            </section>
          </div>
        </aside>
        {menu && menuObj ? (
          <div className="rmenu" role="menu" aria-label={'Actions for ' + menuObj.name} style={{ left: menu.x, top: menu.up ? undefined : menu.y, bottom: menu.up ? menu.y : undefined }} onKeyDown={onMenuKey}>
            <button type="button" role="menuitem" onClick={() => { setMenu(null); removeFromHere(menuObj); }}>Remove from here</button>
          </div>
        ) : null}
      </main>
    </>
  );
}
