// Where a compare pill ("Original", "Result") starts to fade, as a percent of the frame width.
// CSS ramps the pill's opacity from 0 at this side width to 1 at this + RAMP (see .ptag/.stag in
// landing.css), keyed off the same --split value the slider writes, so there is no per-frame state
// and no flicker at the threshold. Plain JS (with a .d.ts) so `node --test` can run its test.

/** Side width (%) below which a short pill starts to fade: the brief's ~22% from the edge, mid-ramp. */
export const MIN_FADE_AT = 19;
/** Width of the opacity ramp, in percent of the frame. Mirrored in landing.css (the "/ 6"). */
export const RAMP = 6;
/** Room kept between the pill and the divider line, in px. */
export const GAP_PX = 8;

/**
 * @param {number} pillPx   rendered pill width
 * @param {number} insetPx  pill distance from its frame edge
 * @param {number} framePx  frame width
 * @returns {number} side width (%) at which the pill is fully faded out
 */
export function pillFadeAt(pillPx, insetPx, framePx) {
  if (!(framePx > 0)) return MIN_FADE_AT;
  const need = ((pillPx + insetPx + GAP_PX) / framePx) * 100;
  // A pill wider than the frame can never fit: keep it reachable near the far edge.
  return Math.round(Math.min(100 - RAMP, Math.max(MIN_FADE_AT, need)) * 10) / 10;
}

/**
 * Measures each pill in `frame` and writes its threshold to `--fade-at`. Call on resize and when a
 * pill's text changes; it never runs per animation frame.
 * @param {HTMLElement | null} frame
 * @param {string} selector
 */
export function syncPillFade(frame, selector) {
  if (!frame) return;
  const fw = frame.getBoundingClientRect().width;
  frame.querySelectorAll(selector).forEach((el) => {
    const pill = /** @type {HTMLElement} */ (el);
    const cs = getComputedStyle(pill);
    const inset = parseFloat(pill.classList.contains('r') ? cs.right : cs.left) || 0;
    pill.style.setProperty('--fade-at', String(pillFadeAt(pill.offsetWidth, inset, fw)));
  });
}
