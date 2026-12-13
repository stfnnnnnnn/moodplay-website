/* Page scrolling, in one of two modes (set by CSS, see "Page scroller" in index.css):
   - desktop (a fine pointer that can hover, so scrollbars take space): html is fixed to the window and BODY is the
     scroll container. The root scrollbar always paints a flat lane in the canvas colour; body's scrollbar instead
     sits on top of whatever is behind it (the demo's fixed blooms, the landing's EdgeBlooms strip).
   - touch and phones: the window scrolls as usual, so the address bar still collapses and overscroll feels native.
   Code that scrolls the page, reads its offset or listens for its scroll goes through these helpers, so it works
   in both modes. The mode is read from the computed style each call (CSS is the one source of truth). */

/** True when body is the page's scroll container (the desktop mode). */
export function bodyScrolls(): boolean {
  const b = document.body;
  if (!b) return false;
  // html overflow:hidden is what makes body's own overflow apply to body instead of the window
  return getComputedStyle(document.documentElement).overflowY === 'hidden' && /(auto|scroll)/.test(getComputedStyle(b).overflowY);
}

/** The element that scrolls the page: body in the desktop mode, else the window. */
export const getScroller = (): HTMLElement | Window => (bodyScrolls() ? document.body : window);

/** How far the page is scrolled down, in px. */
export const pageScrollTop = (): number => (bodyScrolls() ? document.body.scrollTop : window.scrollY);

/** Scroll the page to `top` (instant unless asked otherwise, so a smooth scroll-behavior never animates it). */
export function pageScrollTo(top: number, behavior: ScrollBehavior = 'instant'): void {
  getScroller().scrollTo({ top, left: 0, behavior });
}

/** Height of the page's visible area (excludes a horizontal scrollbar). */
export const pageViewHeight = (): number => (bodyScrolls() ? document.body.clientHeight : innerHeight);

/** Full scrollable height of the page. */
export const pageScrollHeight = (): number =>
  bodyScrolls() ? document.body.scrollHeight : (document.scrollingElement ?? document.documentElement).scrollHeight;

/** Call `fn` on every page scroll, in either mode. Returns the unsubscribe. */
export function onPageScroll(fn: () => void): () => void {
  // both targets: only the one that scrolls fires, and the mode may change while listening (e.g. a pointer swap)
  const b = document.body;
  window.addEventListener('scroll', fn, { passive: true });
  b.addEventListener('scroll', fn, { passive: true });
  return () => { window.removeEventListener('scroll', fn); b.removeEventListener('scroll', fn); };
}

/**
 * Back/forward and reload restore the page's scroll position. The browser does this itself for the window, but not
 * for body as the scroll container, so in that mode the offset is saved on pagehide and put back on the next load
 * (a bfcache restore keeps the live page and needs nothing). Call once the page's content has rendered.
 * Returns the cleanup.
 */
export function keepPageScroll(key: string): () => void {
  const k = 'mp-scroll:' + key + location.pathname + location.search;
  if (bodyScrolls()) {
    const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
    let saved = 0;
    try { saved = Number(sessionStorage.getItem(k)); } catch { /* storage blocked */ }
    if (nav && (nav.type === 'back_forward' || nav.type === 'reload') && saved > 0) pageScrollTo(saved);
  }
  const save = () => {
    try { if (bodyScrolls()) sessionStorage.setItem(k, String(Math.round(pageScrollTop()))); else sessionStorage.removeItem(k); }
    catch { /* storage full or blocked: no restore, nothing breaks */ }
  };
  window.addEventListener('pagehide', save);
  return () => window.removeEventListener('pagehide', save);
}

const SCROLL_KEYS = new Set([' ', 'PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp']);

/** Can `el` itself scroll further in the direction of `dy`? */
function scrollsToward(el: Element, dy: number): boolean {
  if (el.scrollHeight <= el.clientHeight + 1 || !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return false;
  return dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
}

/**
 * Two things the browser does for the window but not for body as the scroll container. Installed once, at startup;
 * both do nothing with window scrolling.
 * - Keyboard scrolling (Space, Page Up/Down, Home/End, arrows) before anything was clicked or focused: with nothing
 *   focused Chrome scrolls the root, which no longer scrolls. So when such a key arrives with focus on nobody, body
 *   takes focus first (tabindex -1: never in the Tab order; index.css hides its focus ring), and the key's own default
 *   action then scrolls it.
 * - The wheel over a fixed layer (the tour's scrim, a modal's backdrop, a floating picker) or over html itself (a view
 *   transition's overlay): those scroll the root, which skips body, so nothing would move. When no scroller under the pointer takes the
 *   wheel and the page did not claim it, body scrolls by the same amount.
 */
export function installPageScroll(): void {
  document.addEventListener('keydown', e => {
    const b = document.body;
    if (!SCROLL_KEYS.has(e.key) || e.defaultPrevented || !b || document.activeElement !== b || b.matches(':focus') || !bodyScrolls()) return;
    if (!b.hasAttribute('tabindex')) b.tabIndex = -1;
    b.focus({ preventScroll: true });
  }, true);

  window.addEventListener('wheel', e => {
    const b = document.body;
    if (e.defaultPrevented || e.ctrlKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY) || !b || !bodyScrolls()) return;
    // outside body (html itself: a view transition's overlay takes the pointer for its 300ms) counts as fixed too
    const t = e.target instanceof Element ? e.target : null;
    let fixed = !t || !b.contains(t);
    for (let n = t; n && n !== b; n = n.parentElement) {
      if (scrollsToward(n, e.deltaY)) return; // an inner scroller takes it (the browser scrolls that one)
      if (getComputedStyle(n).position === 'fixed') fixed = true;
    }
    if (!fixed) return; // in the page's flow the browser chains to body itself
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * b.clientHeight : e.deltaY;
    b.scrollBy({ top: dy, behavior: 'instant' });
  }, { passive: true });
}
