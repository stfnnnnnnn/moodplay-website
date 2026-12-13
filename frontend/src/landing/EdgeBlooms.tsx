import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { bodyScrolls, onPageScroll } from '../scroller';

/**
 * The blooms behind the page scrollbar (desktop only).
 *
 * On desktop body is the page's scroll container (index.css), and a scroll container clips its content, its local
 * background too, to the area left of its scrollbar. So the landing's blooms, which scroll with the page, stop at the
 * scrollbar and the lane under it would show a flat strip. This strip fills that lane: a fixed layer exactly as wide
 * as the scrollbar, behind it (z-index -1), holding a copy of each bloom marked `data-edge-bloom` at the same page
 * position, and the colour of each full-width band or wave marked `data-edge-extend`. `data-edge-z` orders them as the
 * page paints them. Its track moves with the page on the compositor (a scroll-driven animation on body's --page timeline), so
 * it never lags the content; a browser without scroll timelines moves it from the scroll event instead.
 * With window scrolling (touch, phones) the strip stays hidden (landing.css).
 */
/** Where an element rests in the page: layout offsets (they ignore the reveal transforms), or the box for an SVG. */
function pageBox(el: HTMLElement | SVGElement, body: HTMLElement) {
  if (!(el instanceof HTMLElement)) {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top + body.scrollTop, w: r.width, h: r.height };
  }
  let x = 0, y = 0;
  for (let n: HTMLElement | null = el; n && n !== body; n = n.offsetParent as HTMLElement | null) { x += n.offsetLeft; y += n.offsetTop; }
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

export default function EdgeBlooms() {
  const trackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const track = trackRef.current, strip = track?.parentElement;
    if (!track || !strip) return;
    const timeline = typeof CSS !== 'undefined' && CSS.supports('animation-timeline: --page');
    const body = document.body;
    let raf = 0;

    const measure = () => {
      raf = 0;
      const sbw = bodyScrolls() ? innerWidth - body.clientWidth : 0;
      strip.style.width = sbw + 'px';
      track.textContent = '';
      if (sbw <= 0) return;
      track.style.height = body.scrollHeight + 'px';
      track.style.setProperty('--range', body.scrollHeight - body.clientHeight + 'px');
      const W = body.clientWidth;
      document.querySelectorAll<HTMLElement | SVGElement>('[data-edge-bloom],[data-edge-extend]').forEach(src => {
        const { x, y, w, h } = pageBox(src, body), cs = getComputedStyle(src);
        let c: HTMLElement | SVGElement;
        if (src.hasAttribute('data-edge-bloom')) {
          // a bloom that runs past the edge: the same bloom at the same place, so the lane shows its next few px
          c = document.createElement('i');
          c.style.cssText = `left:${x - W}px;width:${w}px;background-image:${cs.backgroundImage};opacity:${cs.opacity}`;
        } else if (src instanceof SVGElement) {
          // a full-width shape (the band's waves): its last columns, carried into the lane
          c = src.cloneNode(true) as SVGElement;
          c.removeAttribute('data-edge-extend');
          c.style.cssText = `left:${sbw - w}px;width:${w}px;border-radius:0`;
        } else {
          // a full-width band: its colour, carried into the lane
          c = document.createElement('i');
          c.style.cssText = `left:0;width:100%;border-radius:0;background-color:${cs.backgroundColor};background-image:${cs.backgroundImage}`;
        }
        c.style.top = y + 'px'; c.style.height = h + 'px'; c.style.zIndex = src.dataset.edgeZ ?? '0';
        track.append(c);
      });
      if (!timeline) track.style.transform = `translateY(${-body.scrollTop}px)`;
    };
    const later = () => { if (!raf) raf = requestAnimationFrame(measure); };

    measure();
    const ro = new ResizeObserver(later);
    if (body.firstElementChild) ro.observe(body.firstElementChild);
    ro.observe(body);
    window.addEventListener('resize', later);
    document.fonts?.ready.then(later, () => {});
    const off = timeline ? () => {} : onPageScroll(() => { track.style.transform = `translateY(${-body.scrollTop}px)`; });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('resize', later); off(); };
  }, []);

  return createPortal(
    <div className="edge-blooms" aria-hidden="true"><div className="eb-track" ref={trackRef} /></div>,
    document.body,
  );
}
