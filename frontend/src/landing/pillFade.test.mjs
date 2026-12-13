// Run: node --test src/landing/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_FADE_AT, RAMP, pillFadeAt } from './pillFade.js';

test('short pills use the ~22% default (fade starts at 19, ramp midpoint 22)', () => {
  assert.equal(pillFadeAt(70, 14, 760), MIN_FADE_AT);
  assert.equal(MIN_FADE_AT + RAMP / 2, 22);
});

test('long pills fade before the divider reaches them', () => {
  // 230px pill, 16px inset, 900px frame: (230 + 16 + 8) / 900 = 28.2%
  assert.equal(pillFadeAt(230, 16, 900), 28.2);
});

test('a pill wider than the frame stays reachable', () => {
  assert.equal(pillFadeAt(500, 8, 300), 100 - RAMP);
});

test('a frame with no width falls back to the default', () => {
  assert.equal(pillFadeAt(80, 14, 0), MIN_FADE_AT);
  assert.equal(pillFadeAt(80, 14, Number.NaN), MIN_FADE_AT);
});
