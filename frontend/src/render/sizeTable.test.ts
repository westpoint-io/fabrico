import { describe, expect, it } from 'vitest';
import { W, chassisBand, deviceOutline, quantumOf } from './sizeTable.ts';

// sizeTable.test.ts - the size table's rules, driven with plain numbers.
//
// The size table is a pure module (no Pixi, no DOM), so every rule here runs under vitest's
// node environment with no GL context. Expected values are literals, copied by hand from the
// design tables, never computed by calling the module under test. The drawn result is
// measured in the browser by the capture set, which grades each machine outline's four sides
// against `W` at the cell's quantum.

/** The quanta the outline cases are checked at: whole, boot, 1.18 x boot, half, full-screen boot. */
const OUTLINE_QUANTA = [1, 1.3027, 1.181793212890625 * 1.3027, 2, 2.8853387774251424];

/** True when `v` is a whole number to within float noise. */
function whole(v: number): boolean {
  return Math.abs(v - Math.round(v)) < 1e-9;
}

describe('W, the body and outline rule', () => {
  it('a 3 px stroke at quantum 1 is 3 device px', () => {
    expect(W(3, 1)).toBe(3);
  });
  it('a 3 px stroke at the boot quantum 1.3027 is 4 device px', () => {
    expect(W(3, 1.3027)).toBe(4);
  });
  it('a 3 px stroke at quantum 0.5 is 2 device px, the half rounding up', () => {
    expect(W(3, 0.5)).toBe(2);
  });
  it('a 1 px stroke at quantum 0.5 is 1 device px, the half rounding up', () => {
    expect(W(1, 0.5)).toBe(1);
  });
  it('a 3 px stroke at quantum 0.25 is held at 1 device px', () => {
    expect(W(3, 0.25)).toBe(1);
  });
  it('a quantum of 0, -1, NaN or Infinity reads as quantum 1', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(quantumOf(bad)).toBe(1);
      expect(W(3, bad)).toBe(3);
    }
  });
});

describe('deviceOutline, the chassis box as four filled rects', () => {
  it('a one-cell box with inset 2 and stroke 3 at quantum 1 has outer edges 2 and 30, inner 5 and 27', () => {
    const r = deviceOutline(32, 32, 2, 3, 1);
    expect(r.top).toEqual({ x: 2, y: 2, w: 28, h: 3 });
    expect(r.bottom).toEqual({ x: 2, y: 27, w: 28, h: 3 });
    expect(r.left).toEqual({ x: 2, y: 2, w: 3, h: 28 });
    expect(r.right).toEqual({ x: 27, y: 2, w: 3, h: 28 });
  });

  for (const q of OUTLINE_QUANTA) {
    it(`every edge lands on a whole device px and all four sides match at quantum ${q}`, () => {
      const r = deviceOutline(32, 32, 2, 3, q);
      for (const rect of [r.top, r.right, r.bottom, r.left]) {
        expect(whole(rect.x * q), `x ${rect.x} at q ${q}`).toBe(true);
        expect(whole(rect.y * q), `y ${rect.y} at q ${q}`).toBe(true);
        expect(whole((rect.x + rect.w) * q), `right edge at q ${q}`).toBe(true);
        expect(whole((rect.y + rect.h) * q), `bottom edge at q ${q}`).toBe(true);
      }
      const sides = [r.top.h, r.bottom.h, r.left.w, r.right.w].map((s) => Math.round(s * q));
      expect(new Set(sides).size).toBe(1);
      expect(sides[0]).toBe(W(3, q));
    });
  }

  it('a one-cell box and a 2 x 3 box get the same side width at the same quantum', () => {
    for (const q of OUTLINE_QUANTA) {
      const small = deviceOutline(32, 32, 2, 3, q);
      const big = deviceOutline(64, 96, 2, 3, q);
      expect(big.top.h).toBe(small.top.h);
      expect(big.left.w).toBe(small.left.w);
      expect(big.right.w).toBe(small.right.w);
      expect(big.bottom.h).toBe(small.bottom.h);
    }
  });

  it('a degenerate quantum draws the quantum-1 outline', () => {
    expect(deviceOutline(32, 32, 2, 3, Number.NaN)).toEqual(deviceOutline(32, 32, 2, 3, 1));
    expect(deviceOutline(32, 32, 2, 3, 0)).toEqual(deviceOutline(32, 32, 2, 3, 1));
  });
});

describe('chassisBand, where the drawn chassis sits in device px from the cell edge', () => {
  it('at quantum 1 the band runs from 2 to 5', () => {
    expect(chassisBand(1)).toEqual({ outer: 2, inner: 5 });
  });
  it('at the boot quantum 1.3027 the band runs from 3 to 7', () => {
    expect(chassisBand(1.3027)).toEqual({ outer: 3, inner: 7 });
  });
  it('at quantum 2 the band runs from 4 to 10', () => {
    expect(chassisBand(2)).toEqual({ outer: 4, inner: 10 });
  });
});
