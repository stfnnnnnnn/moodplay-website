import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import './firstrun.css';
import { Scene } from '../scene';
import { useDemo } from '../store';
import { demoHref, go } from '../nav';
import { prefersReducedMotion } from '../ui';
import { pageScrollTo, pageScrollTop } from '../../scroller';

/* First run (first-run-v3.html). Once per session (state.firstRunSeen), and on every "Try the demo" (?intro=1):
   1. Launch (1.25 s): the compare handle sweeps across the wordmark and colours it, the stage lights come up,
      then the wordmark flies into the welcome heading (550 ms) while the dark backdrop wipes away.
   2. Welcome holds 4 s (the timer pauses while the tab is hidden). Leaving it, the big "MoodPlay" glides up into the
      small top-left wordmark (420 ms) as the features page fades in under it (and back on Back) (task C).
      Launch + welcome + hand-off = about 3.75 s (owner, round 16 R2: 3.5 to 4 s).
      A click or key at any moment skips to the same hand-off, from wherever the name is painted: during the launch the
      launch's own wordmark glides into the top-left spot while the backdrop wipes away (skipTo), during the welcome the
      heading's name does (show). Never a jump, never a second fade. Reduced motion: the welcome, then a crossfade.
   3. Features, then How it works, with "Colorize my own video" and "Start tutorial". Leaving the intro, the top-left
      wordmark hands off to the app's top-bar wordmark (a shared view-transition name, DemoApp + demo.css).
   The shell marks the intro seen when it navigates away from it (DemoApp), in the same update as the new screen. */

/** the launch plays this long before its wordmark flies into the welcome heading, in FLY_MS */
const FLY_AT = 1250, FLY_MS = 550;
/** the welcome holds this long once the name has landed (reduced motion: the whole welcome, no launch) */
const HOLD = 4000, HOLD_REDUCED = 5800;
const SCREENS = 3;
/* the hand-off to the features page (the name glides into the top-left wordmark): the same pace for the natural end,
   an early skip and a slide change to or from the welcome (round 16 R2: about 350 to 450 ms) */
const WM_MS = 420;
const WM_EASE = 'cubic-bezier(.2,.8,.2,1)';

/** l = left edge, w = width, c = vertical centre (the two names' boxes differ in line-height, their centres do not) */
interface Box { l: number; w: number; c: number }
/** The painted text of a wordmark: from its first word's left edge to its last word's right edge (transforms included). */
function textBox(el: Element | null): Box | null {
  const a = el?.firstElementChild?.getBoundingClientRect(), b = el?.lastElementChild?.getBoundingClientRect();
  if (!a || !b || b.right - a.left < 1) return null;
  return { l: a.left, w: b.right - a.left, c: (Math.min(a.top, b.top) + Math.max(a.bottom, b.bottom)) / 2 };
}

/** play = the launch, fly = its wordmark flying into the welcome heading, hand = a skip's hand-off, done = landed */
type Phase = 'play' | 'fly' | 'hand' | 'done';

export default function FirstRun() {
  const { dispatch } = useDemo();
  const [reduce] = useState(prefersReducedMotion);
  const [cur, setCur] = useState(0);
  const [dir, setDir] = useState<'fwd' | 'back'>('fwd'); // which way the last slide change went (CSS mirrors the slide)
  const [phase, setPhase] = useState<Phase>(reduce ? 'done' : 'play');
  const [landed, setLanded] = useState(reduce);

  const curRef = useRef(0);
  const phaseRef = useRef<Phase>(phase);
  const introRef = useRef<HTMLDivElement>(null);
  const wordRef = useRef<HTMLDivElement>(null);
  const colrRef = useRef<HTMLSpanElement>(null);
  const handleRef = useRef<HTMLSpanElement>(null);
  const targetRef = useRef<HTMLSpanElement>(null);
  const timers = useRef<number[]>([]);
  const flight = useRef<Animation | null>(null);
  const auto = useRef<{ t: number | null; left: number; t0: number }>({ t: null, left: reduce ? HOLD_REDUCED : HOLD, t0: 0 });
  const rootRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const wmkRef = useRef<HTMLAnchorElement>(null);
  const glide = useRef<Animation | null>(null);
  const glideFrom = useRef<Box | null>(null);

  /** The welcome heading's name where it rests (its slide's own enter / leave offset taken out). */
  const bigBox = useCallback((): Box | null => {
    const b = textBox(targetRef.current), hero = heroRef.current;
    if (!b || !hero) return b;
    const tf = getComputedStyle(hero).transform;
    const m = tf && tf !== 'none' ? new DOMMatrixReadOnly(tf) : null;
    return m ? { l: b.l - m.m41, w: b.w, c: b.c - m.m42 } : b;
  }, []);

  // The "How it works" numbers use Sora (ruling R5): no font is loaded at runtime, so the demo makes no third-party request.

  const show = useCallback((i: number) => {
    i = Math.max(0, Math.min(SCREENS - 1, i));
    if (i === curRef.current) return;
    // every slide starts at its top (phones scroll the page; a slide must not open mid-way, and the name's glide must
    // start from the header where it is painted, not from off-screen). Before any measuring below.
    if (pageScrollTop() || window.scrollX) pageScrollTo(0);
    // to or from the welcome: remember where the name is painted now (mid-glide, or the big heading, or the small
    // wordmark); the glide starts from there once the new slide is laid out (layout effect below)
    if (!reduce && (i === 0) !== (curRef.current === 0)) {
      glideFrom.current = !glide.current && curRef.current === 0 ? bigBox() : textBox(wmkRef.current);
    }
    setDir(i > curRef.current ? 'fwd' : 'back');
    curRef.current = i;
    setCur(i);
    // the heading takes focus once its screen is shown (it can still be hidden on the first frame, as with reduced
    // motion): retry for a few frames
    const focusH = (tries: number) => requestAnimationFrame(() => {
      if (curRef.current !== i) return;
      const h = document.getElementById('fr-h' + i);
      h?.focus({ preventScroll: true });
      if (h && document.activeElement !== h && tries < 10) focusH(tries + 1);
    });
    focusH(0);
  }, [reduce, bigBox]);

  /* The name travels with the slide change (FLIP): the small top-left wordmark is the one element that moves. It is
     drawn where the name was (big, in the welcome heading) and glides to where it belongs: its own place on the
     features and how-it-works slides, or back into the heading on the welcome. While it flies (data-wfly) the
     heading's name is hidden; when it lands, CSS shows the one that belongs to the slide, on the same pixels.
     Transform only, one WAAPI animation; a new slide change mid-glide starts from where the name is. */
  const runGlide = useCallback((from: Box, toBig: boolean, ms: number) => {
    const wmk = wmkRef.current, root = rootRef.current;
    if (!wmk || !root) return;
    glide.current?.cancel(); glide.current = null;
    const rest = textBox(wmk), box = wmk.getBoundingClientRect();
    const to = toBig ? bigBox() : rest;
    if (!rest || !to) { delete root.dataset.wfly; return; }
    // scaled about the text's left edge on its centre line, so the name's left edge and centre land on the target's
    const at = (x: Box) => `translate(${x.l - rest.l}px,${x.c - rest.c}px) scale(${x.w / rest.w})`;
    wmk.style.transformOrigin = `${rest.l - box.left}px ${rest.c - box.top}px`;
    root.dataset.wfly = '';
    const a = wmk.animate([{ transform: at(from) }, { transform: at(to) }], { duration: ms, easing: WM_EASE, fill: 'forwards' });
    glide.current = a;
    a.onfinish = () => {
      if (glide.current !== a) return;
      glide.current = null;
      delete root.dataset.wfly;
      a.cancel();
    };
  }, [bigBox]);
  // Measured in the commit (layout effect), the standard FLIP trade-off: one forced layout per slide change, so the
  // name is never painted a frame in the wrong place.
  useLayoutEffect(() => {
    const from = glideFrom.current;
    glideFrom.current = null;
    if (from) runGlide(from, cur === 0, WM_MS);
  }, [cur, runGlide]);
  // a resize mid-glide re-aims it: from where the name is painted now to the re-measured target, in the time left
  useEffect(() => {
    const onResize = () => {
      const a = glide.current, from = textBox(wmkRef.current);
      if (!a || !from) return;
      const left = WM_MS - Number(a.currentTime ?? 0);
      runGlide(from, curRef.current === 0, Math.max(60, left));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [runGlide]);
  useEffect(() => () => { glide.current?.cancel(); }, []);

  const autoStop = useCallback(() => {
    const a = auto.current;
    if (a.t != null) { clearTimeout(a.t); a.t = null; a.left = Math.max(0, a.left - (Date.now() - a.t0)); }
  }, []);
  const autoStart = useCallback(() => {
    autoStop();
    const a = auto.current;
    if (curRef.current !== 0 || phaseRef.current !== 'done' || document.hidden) return;
    a.t0 = Date.now();
    a.t = window.setTimeout(() => { a.t = null; if (curRef.current === 0) show(1); }, a.left);
  }, [autoStop, show]);

  const setP = useCallback((p: Phase) => { phaseRef.current = p; setPhase(p); }, []);

  // the welcome heading takes focus as the launch lands (or at once with reduced motion), so a screen reader announces
  // "Welcome to MoodPlay" each time the intro plays; only when nothing else has focus (it never steals focus)
  const focusWelcome = useCallback(() => {
    const h = document.getElementById('fr-h0'), act = document.activeElement;
    if (curRef.current === 0 && h && (act == null || act === document.body)) h.focus({ preventScroll: true });
  }, []);

  const land = useCallback(() => {
    setP('done'); setLanded(true);
    // the features page is painted once, unseen, while the welcome holds still ("Welcome to" has risen by then), so its
    // first paint (cards, scene drawings: costly on a slow machine) doesn't stall the glide out of the welcome
    timers.current.push(window.setTimeout(() => rootRef.current?.setAttribute('data-warm', ''), 520));
    auto.current.left = HOLD;
    autoStart();
    focusWelcome();
  }, [autoStart, setP, focusWelcome]);

  /* A skip during the launch (round 16 R2): its wordmark glides from where it is painted now (mid-sweep or mid-flight)
     straight into the top-left wordmark of the features page, which fades in under the fading backdrop. The colour
     reveal and the tint finish on the way; at the end the top-left wordmark takes over on the same pixels. */
  const skipTo = useCallback(() => {
    const ph = phaseRef.current;
    if (ph !== 'play' && ph !== 'fly') return;
    timers.current.forEach(clearTimeout); timers.current = [];
    const word = wordRef.current, colr = colrRef.current, handle = handleRef.current, gray = word?.firstElementChild, wmk = wmkRef.current, root = rootRef.current;
    if (!word || !colr || !handle || !gray || !wmk || !root) { flight.current?.cancel(); land(); show(1); return; }
    // where it is painted now (a flight's transform included), then where it sits untransformed
    const gc = gray.getBoundingClientRect(), op = Number(getComputedStyle(word).opacity) || 0;
    const clip = getComputedStyle(colr).clipPath, hs = getComputedStyle(handle), hl = hs.left, ho = hs.opacity;
    flight.current?.cancel(); flight.current = null;
    word.style.animation = 'none'; word.style.opacity = '1';
    colr.style.animation = 'none'; colr.style.clipPath = clip;
    handle.style.animation = 'none'; handle.style.left = hl; handle.style.opacity = ho;
    const a0 = word.getBoundingClientRect(), g0 = gray.getBoundingClientRect();
    // the features page comes in under it: its top-left wordmark waits (data-hand) until the glide lands on it
    root.dataset.hand = '';
    setP('hand'); // (not "landed": the welcome's "Welcome to" must not rise behind the hand-off)
    if (pageScrollTop() || window.scrollX) pageScrollTo(0);
    setDir('fwd'); curRef.current = 1; setCur(1);
    const to = textBox(wmk);
    if (!to || g0.width < 1) { delete root.dataset.hand; land(); return; }
    // scaled about the word's top-left corner (transform-origin 0 0): the name's left edge and centre line land on the target's
    const c0 = (g0.top + g0.bottom) / 2;
    const at = (l: number, c: number, k: number) => `translate(${l - a0.left - k * (g0.left - a0.left)}px,${c - a0.top - k * (c0 - a0.top)}px) scale(${k})`;
    const kc = gc.width / g0.width, kt = to.w / g0.width;
    void colr.offsetWidth; // the reveal and the knob carry on from where they are
    colr.style.transition = `clip-path ${WM_MS}ms ${WM_EASE}`; colr.style.clipPath = 'inset(-20% -12% -20% 0)';
    handle.style.transition = 'opacity .15s'; handle.style.opacity = '0';
    const a = word.animate([{ transform: at(gc.left, (gc.top + gc.bottom) / 2, kc), opacity: op }, { transform: at(to.l, to.c, kt), opacity: 1 }],
      { duration: WM_MS, easing: WM_EASE, fill: 'forwards' });
    flight.current = a;
    a.onfinish = () => {
      if (flight.current !== a) return;
      flight.current = null;
      delete root.dataset.hand;
      setP('done');
      const h = document.getElementById('fr-h1');
      if (h && (document.activeElement == null || document.activeElement === document.body)) h.focus({ preventScroll: true });
    };
  }, [land, setP, show]);

  /* the wordmark flies into the welcome heading (FLIP), tinting to the brand colours on the way */
  const fly = useCallback((dur: number) => {
    if (phaseRef.current !== 'play') return;
    timers.current.forEach(clearTimeout); timers.current = [];
    const word = wordRef.current, colr = colrRef.current, handle = handleRef.current, tgt = targetRef.current;
    if (!word || !colr || !handle || !tgt) { land(); return; }
    word.style.animation = 'none'; word.style.opacity = '1';
    colr.style.animation = 'none'; colr.style.clipPath = 'inset(-20% -12% -20% 0)';
    handle.style.animation = 'none'; handle.style.opacity = '0';
    setP('fly');
    const a = word.getBoundingClientRect(), b = tgt.getBoundingClientRect(), k = b.width / a.width;
    flight.current = word.animate(
      [{ transform: 'none' }, { transform: `translate(${b.left - a.left}px,${b.top - a.top}px) scale(${k})` }],
      { duration: dur, easing: 'cubic-bezier(.65,0,.35,1)', fill: 'forwards' });
    timers.current.push(window.setTimeout(() => setLanded(true), dur * .55));
    flight.current.onfinish = () => { flight.current = null; land(); };
  }, [land, setP]);

  // Play once on mount.
  useEffect(() => {
    const ts = timers.current;
    if (reduce) { autoStart(); focusWelcome(); }
    else ts.push(window.setTimeout(() => fly(FLY_MS), FLY_AT));
    const onVis = () => { if (document.hidden) autoStop(); else autoStart(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      ts.forEach(clearTimeout);
      flight.current?.cancel();
      autoStop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [reduce, fly, autoStart, autoStop, focusWelcome]);

  // Keys: during the launch any key skips it; on the welcome any key moves on; then ← / → page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // a key that skips does only that: Space or an arrow must not also scroll the page under the hand-off (phones)
      const skipKey = e.key !== 'Tab' && e.key !== 'Shift';
      if (phaseRef.current === 'play' || phaseRef.current === 'fly') { if (skipKey) { e.preventDefault(); skipTo(); } return; }
      if (phaseRef.current === 'hand') { if (skipKey) e.preventDefault(); return; }
      if (curRef.current === 0) { if (!skipKey) return; e.preventDefault(); autoStop(); show(1); return; }
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('a,button,input')) return;
      if (e.key === 'ArrowRight') show(curRef.current + 1);
      else if (e.key === 'ArrowLeft') show(curRef.current - 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [skipTo, show, autoStop]);

  const startTutorial = () => {
    dispatch({ type: 'createSample' });
    dispatch({ type: 'tour', step: 1 });
    go('home', { tour: 1 });
  };
  const ownVideo = (e: MouseEvent) => {
    e.preventDefault();
    go('upload');
  };

  const introClass = 'intro ' + (phase === 'play' ? 'play' : phase === 'fly' ? 'play fly' : phase === 'hand' ? 'play hand' : 'done');
  const rootClass = 'fr' + (phase !== 'done' ? ' entering' : '') + (landed ? ' landed' : '');
  const scr = (i: number) => 'scr' + (i === cur ? ' on' : '') + (i < cur ? ' past' : '');

  return (
    <div className={rootClass} data-s={cur} data-dir={dir} ref={rootRef}>
      {!reduce && (
        <div className={introClass} ref={introRef} role="presentation" title="Click to skip" onClick={skipTo}>
          <div className="bg"><span className="light lb" /><span className="light lp" /></div>
          <div className="icenter">
            <div className="word" ref={wordRef} aria-label="MoodPlay">
              <span className="gray" aria-hidden="true">MoodPlay</span>
              <span className="colr" ref={colrRef} aria-hidden="true"><span className="m">Mood</span><span className="p">Play</span></span>
              <span className="handle" ref={handleRef} aria-hidden="true"><span className="knob"><i className="l" /><i className="r" /></span></span>
            </div>
            <p className="tag">Color every object. Set the mood.</p>
          </div>
          <span className="iskip">Click or press any key to skip</span>
        </div>
      )}

      <div className="fr-app">
        <span className="fr-bloom" style={{ width: 720, height: 720, left: -260, top: -180, background: 'rgba(255,184,210,.7)' }} aria-hidden="true" />
        <span className="fr-bloom" style={{ width: 760, height: 760, right: -280, top: 120, background: 'rgba(180,206,248,.75)' }} aria-hidden="true" />
        <span className="fr-bloom" style={{ width: 520, height: 520, left: '28%', bottom: -340, background: 'rgba(255,206,224,.55)' }} aria-hidden="true" />

        <header className="fr-top">
          {/* the wordmark links to the website's landing page on every demo screen (owner, round 14 D1) */}
          <a className="wmk" href={import.meta.env.BASE_URL || '/'} aria-label="MoodPlay website" ref={wmkRef}><span className="m">Mood</span><span className="p">Play</span></a>
        </header>

        <main>
          {/* 1. welcome */}
          <section className={scr(0) + ' fr-hero'} ref={heroRef} aria-labelledby="fr-h0" aria-hidden={cur !== 0}
            onClick={() => { if (phaseRef.current === 'done' && curRef.current === 0) { autoStop(); show(1); } }}>
            <h1 id="fr-h0" tabIndex={-1}>
              <span className="w">Welcome to</span>
              <span className="wm" ref={targetRef}><span className="b">Mood</span><span className="p">Play</span></span>
            </h1>
          </section>

          {/* 2. features */}
          <section className={scr(1) + ' fr-feat'} aria-labelledby="fr-h1" aria-hidden={cur !== 1}>
            <div className="sec-h"><h2 id="fr-h1" tabIndex={-1}><span className="p">Your colors.</span> <span className="b">Your mood.</span></h2></div>
            <div className="cards">
              <article className="fr-card">
                <div className="blob" aria-hidden="true" style={{ background: '#FCD3E2', borderRadius: '58% 42% 55% 45%/50% 60% 40% 50%', color: '#9E1F50' }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></svg>
                </div>
                <div className="fx"><ul className="chiplist" aria-label="Object colors in this scene">
                  <li><i style={{ background: '#C8326B' }} /><b>Person 1</b><span>#C8326B</span></li>
                  <li><i style={{ background: '#E39B2D' }} /><b>Car</b><span>#E39B2D</span></li>
                  <li><i style={{ background: '#2A9C9C' }} /><b>Shopfront</b><span>#2A9C9C</span></li>
                  <li><i style={{ background: '#2F6FD6' }} /><b>Person 2</b><span>#2F6FD6</span></li>
                </ul></div>
                <div><h3>Object color control</h3><p>Choose a color for each person or object. It follows them as they move.</p></div>
              </article>
              <article className="fr-card">
                <div className="blob" aria-hidden="true" style={{ background: '#C9DCFA', borderRadius: '45% 55% 40% 60%/55% 45% 55% 45%', color: '#1A3D8F' }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 5v14M17 5v14" /></svg>
                </div>
                <div className="fx"><div className="fr-film" aria-hidden="true">
                  {[['Frame 1', .2], ['Frame 40', .35], ['Frame 80', .5], ['Frame 120', .65]].map(([label, p]) => (
                    <figure key={label}><span className="im"><Scene variant="color" viewBox={`${Math.round(1380 * (p as number))} 0 720 900`} /></span><figcaption>{label}</figcaption></figure>
                  ))}
                </div></div>
                <div><h3>No flicker</h3><p>Colors stay steady frame after frame, with no jumping or bleeding.</p></div>
              </article>
              <article className="fr-card">
                <div className="blob" aria-hidden="true" style={{ background: 'linear-gradient(90deg,#FCD3E2 50%,#C9DCFA 50%)', borderRadius: '52% 48% 60% 40%/45% 55% 45% 55%', color: '#0E1B33' }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" /></svg>
                </div>
                <div className="fx"><div className="bands" aria-hidden="true">
                  <Scene variant="color" />
                  <span className="g" style={{ left: 0 }} />
                  <span className="g g-tokyo" style={{ left: '25%' }} />
                  <span className="g g-sunny" style={{ left: '50%' }} />
                  <span className="g g-blues" style={{ left: '75%' }} />
                  <div className="lbls"><span>Neutral</span><span>Neo Tokyo</span><span>Warm Sunny</span><span>Sunday Blues</span></div>
                </div></div>
                <div><h3>Mood styles</h3><p>Four looks for the whole scene: Neutral Realistic, Neo Tokyo, Warm Sunny and Sunday Blues.</p></div>
              </article>
            </div>
          </section>

          {/* 3. how it works */}
          <section className={scr(2)} aria-labelledby="fr-h2" aria-hidden={cur !== 2}>
            <div className="sec-h"><h2 id="fr-h2" tabIndex={-1}>How it works</h2><p>Five steps from a black-and-white clip to a finished video.</p></div>
            <ol className="tl">
              <li style={{ '--c': 'var(--pink)' } as CSSProperties}><span className="n">01</span><h3>Upload</h3><p>Add a black-and-white clip. MP4, MOV or AVI.</p></li>
              <li style={{ '--c': 'var(--pink)' } as CSSProperties}><span className="n">02</span><h3>Detect</h3><p>MoodPlay finds the people and objects in every frame.</p></li>
              <li className="mid" style={{ '--c': 'var(--ink)' } as CSSProperties}><span className="n">03</span><h3>Colorize</h3><p>Pick a color for each object. Skip any to keep its original look.</p></li>
              <li style={{ '--c': 'var(--blue)' } as CSSProperties}><span className="n">04</span><h3>Mood</h3><p>Choose one look for the whole scene.</p></li>
              <li style={{ '--c': 'var(--blue)' } as CSSProperties}><span className="n">05</span><h3>Results</h3><p>Compare with the original and save the finished MP4.</p></li>
            </ol>
          </section>
        </main>

        <nav className="bar" aria-label="Welcome steps" aria-hidden={cur === 0} inert={cur === 0}>
          <span><button className="btn btn-quiet fr-back" type="button" onClick={() => show(cur - 1)}>Back</button></span>
          <span className="dots" role="img" aria-label={`Step ${Math.max(1, cur)} of 2`}>{[1, 2].map(i => <i key={i} className={i === cur ? 'on' : undefined} />)}</span>
          <span className="r">
            {cur < 2 && <button className="btn btn-pink" type="button" onClick={() => show(cur + 1)}>Continue</button>}
            {cur === 2 && <a className="btn btn-line" href={demoHref('upload')} onClick={ownVideo}>Colorize my own video</a>}
            {cur === 2 && <button className="btn btn-pink" type="button" onClick={startTutorial} data-tour="tut_start_tutorial">Start tutorial</button>}
          </span>
        </nav>
      </div>
    </div>
  );
}
