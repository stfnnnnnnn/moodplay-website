import { useEffect, type DependencyList, type RefObject } from 'react';
import { syncPillFade } from './pillFade';

/**
 * Keeps each compare pill's `--fade-at` threshold in step with its rendered width, so a long pill
 * fades before the divider reaches it. Runs on resize and when a pill's text changes, never per frame:
 * the fade itself is CSS keyed off `--split`.
 */
export function usePillFade(frameRef: RefObject<HTMLElement | null>, selector: string, deps: DependencyList) {
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return;
    const run = () => syncPillFade(frame, selector);
    run();
    const ro = new ResizeObserver(run);
    ro.observe(frame);
    frame.querySelectorAll(selector).forEach((p) => ro.observe(p));
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
