import { describe, expect, it } from 'vitest';
import {
  MARKER_MAX_ACROSS,
  SIZE_TABLE,
  W,
  alertRingBand,
  beltCapRadius,
  chassisBand,
  collarRingRadius,
  collarRingStroke,
  curvedW,
  deviceOutline,
  faultCapRingRadius,
  faultCapRingStroke,
  hoverBand,
  markerAcross,
  plugStemWidth,
  quantumOf,
  selectionBand,
} from './sizeTable.ts';
import { NUB_STROKE } from '../protocol/ports.ts';
import { LOCKED_SKIN } from './synth/skins/locked.ts';
import { railBandAt, treadBandAt } from './synth/beltGeometry.ts';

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

// ---------------------------------------------------------------------------
// The full table. Every expected number below is copied by hand from the design's "Device px at
// the named zooms" tables for ratios 1 and 2, at zoom 0.25, 1 and 4.
// ---------------------------------------------------------------------------

type EntryName = keyof typeof SIZE_TABLE;

/** Device px for one entry at zoom 0.25, 1 and 4, at ratio `dpr`. */
function at(name: EntryName, dpr: number): number[] {
  return [0.25, 1, 4].map((z) => {
    const v = SIZE_TABLE[name].device(z, dpr);
    // Markers are drawn sizes, read to one decimal like the design table.
    return SIZE_TABLE[name].role === 'marker' ? Math.round(v * 10) / 10 : v;
  });
}

describe('the size table at zoom 0.25, 1 and 4', () => {
  it('the chassis outline is 1 / 3 / 12 device px at ratio 1 and 2 / 6 / 24 at ratio 2', () => {
    expect(at('chassisOutline', 1)).toEqual([1, 3, 12]);
    expect(at('chassisOutline', 2)).toEqual([2, 6, 24]);
  });
  it('glyph strokes, label borders, the selection outline and the alert ring are 1 / 2 / 8 and 1 / 4 / 16', () => {
    for (const name of ['glyphStroke', 'labelBorder', 'selection', 'alertRing'] as const) {
      expect(at(name, 1), name).toEqual([1, 2, 8]);
      expect(at(name, 2), name).toEqual([1, 4, 16]);
    }
  });
  it('the hover ring is 1 / 1 / 4 and 1 / 2 / 8', () => {
    expect(at('hoverRing', 1)).toEqual([1, 1, 4]);
    expect(at('hoverRing', 2)).toEqual([1, 2, 8]);
  });
  it('the rotate-handle ring is 1 / 2 / 6 and 1 / 3 / 12', () => {
    expect(at('rotateRing', 1)).toEqual([1, 2, 6]);
    expect(at('rotateRing', 2)).toEqual([1, 3, 12]);
  });
  it('nub strokes are 1 / 1 / 5 and 1 / 3 / 10', () => {
    expect(at('nubStroke', 1)).toEqual([1, 1, 5]);
    expect(at('nubStroke', 2)).toEqual([1, 3, 10]);
  });
  it('a curved stroke never draws under 1.5 device px: the fault ring is 1.5 / 1.5 / 5 and 1.5 / 3 / 10', () => {
    expect([0.25, 1, 4].map((z) => curvedW(NUB_STROKE, z))).toEqual([1.5, 1.5, 5]);
    expect([0.25, 1, 4].map((z) => curvedW(NUB_STROKE, z * 2))).toEqual([1.5, 3, 10]);
  });
  it('the belt tread is 1 / 2 / 8 and 1 / 4 / 16', () => {
    expect(at('treadBand', 1)).toEqual([1, 2, 8]);
    expect(at('treadBand', 2)).toEqual([1, 4, 16]);
  });
  it('the plug stem is 2 / 8 / 32 and 4 / 16 / 64', () => {
    expect(at('plugStem', 1)).toEqual([2, 8, 32]);
    expect(at('plugStem', 2)).toEqual([4, 16, 64]);
  });
  it('the rail is 1 / 1 / 4 and 1 / 2 / 8', () => {
    expect(at('rail', 1)).toEqual([1, 1, 4]);
    expect(at('rail', 2)).toEqual([1, 2, 8]);
  });
  it('the lane is 6 / 20 / 80 and 10 / 40 / 160', () => {
    expect(at('lane', 1)).toEqual([6, 20, 80]);
    expect(at('lane', 2)).toEqual([10, 40, 160]);
  });
  it('the cable is 1 / 2 / 8 and 2 / 4 / 16', () => {
    expect(at('cable', 1)).toEqual([1, 2, 8]);
    expect(at('cable', 2)).toEqual([2, 4, 16]);
  });
  it('the belt cap is 3.0 / 12.0 / 48.0 and 6.0 / 24.0 / 96.0 across', () => {
    expect(at('beltCap', 1)).toEqual([3, 12, 48]);
    expect(at('beltCap', 2)).toEqual([6, 24, 96]);
  });
  it('the item dot is 2.8 / 4.8 / 19.2 and 5.6 / 9.6 / 38.4 across', () => {
    expect(at('itemDot', 1)).toEqual([2.8, 4.8, 19.2]);
    expect(at('itemDot', 2)).toEqual([5.6, 9.6, 38.4]);
  });
  it('the junction collar is 4.0 / 16.0 / 64.0 and 8.0 / 32.0 / 128.0 across', () => {
    expect(at('collar', 1)).toEqual([4, 16, 64]);
    expect(at('collar', 2)).toEqual([8, 32, 128]);
  });
  it('the fault-exit cap is 3.5 / 14.0 / 56.0 and 7.0 / 28.0 / 112.0 across', () => {
    expect(at('faultCap', 1)).toEqual([3.5, 14, 56]);
    expect(at('faultCap', 2)).toEqual([7, 28, 112]);
  });
});

describe('every entry is the width its drawer draws (WR-03)', () => {
  // The table's numbers mean nothing if a drawer draws something else. Each case reads the drawer's
  // own function at the locked skin and compares it with the entry, across ratio 1, 1.18 and 2 and
  // the zooms from the floor to 4, so a drawer changed to another width fails here.
  const cases: [string, (q: number) => number][] = [
    ['chassisOutline', (q) => chassisBand(q, LOCKED_SKIN.strokeStructural).inner - chassisBand(q, LOCKED_SKIN.strokeStructural).outer],
    ['alertRing', (q) => alertRingBand(q, LOCKED_SKIN.strokeDetail).inner - alertRingBand(q, LOCKED_SKIN.strokeDetail).outer],
    ['hoverRing', (q) => hoverBand(q).inner - hoverBand(q).outer],
    ['selection', (q) => selectionBand(q).inner - selectionBand(q).outer],
    ['treadBand', (q) => Math.round((treadBandAt(q).hi - treadBandAt(q).lo) * q)],
    ['plugStem', (q) => Math.round(plugStemWidth(q) * q)],
    ['lane', (q) => 2 * railBandAt(q).d],
  ];
  for (const [name, drawn] of cases) {
    it(`${name}`, () => {
      for (const dpr of [1, 1.181793212890625, 2]) {
        for (const zoom of [0.25, 0.5, 0.75, 1, 1.3027, 2, 4]) {
          expect(drawn(zoom * dpr), `${name} at zoom ${zoom}, ratio ${dpr}`).toBe(SIZE_TABLE[name as keyof typeof SIZE_TABLE].device(zoom, dpr));
        }
      }
    });
  }
  it('collarRing and nubStroke, curved strokes on their entries', () => {
    for (const q of [0.25, 0.59, 1, 2.36, 4]) {
      expect(collarRingStroke(q) * q, `q ${q}`).toBeCloseTo(curvedW(SIZE_TABLE.collarRing.native, q), 9);
      expect(SIZE_TABLE.nubStroke.native).toBe(NUB_STROKE);
    }
  });
});

describe('the belt end marks: caps, collars and the plug stem', () => {
  it('a plug cap is 6 world px in radius at zoom 0.25, 0.5, 1 and 4, and at a degenerate zoom', () => {
    for (const z of [0.25, 0.5, 1, 4, 0, Number.NaN]) expect(beltCapRadius(z), `zoom ${z}`).toBe(6);
  });
  it('the collar ring sits on radius 7 at every zoom', () => {
    for (const z of [0.25, 0.5, 1, 4]) expect(collarRingRadius(z), `zoom ${z}`).toBe(7);
  });
  it('the collar ring stroke is 6 / 3 / 2 / 2 world px at quantum 0.25 / 0.5 / 1 / 2: never under 1.5 device px', () => {
    expect(collarRingStroke(0.25)).toBe(6);
    expect(collarRingStroke(0.5)).toBe(3);
    expect(collarRingStroke(1)).toBe(2);
    expect(collarRingStroke(2)).toBe(2);
  });
  it('the fault-exit cap ring stroke is 6 / 8/3 / 2 world px at quantum 0.25 / 0.75 / 1', () => {
    expect(faultCapRingStroke(0.25)).toBe(6);
    expect(faultCapRingStroke(0.75)).toBeCloseTo(8 / 3, 12);
    expect(faultCapRingStroke(1)).toBe(2);
  });
  it('the fault-exit cap ring keeps its outer edge at 7 world px: radius 4 / 5.5 / 6 / 6 at zoom 0.25 / 0.5 / 1 / 2', () => {
    expect(faultCapRingRadius(0.25, 0.25)).toBe(4);
    expect(faultCapRingRadius(0.5, 0.5)).toBe(5.5);
    expect(faultCapRingRadius(1, 1)).toBe(6);
    expect(faultCapRingRadius(2, 2)).toBe(6);
  });
  it('the plug stem is 8 / 8 / 10 / 8 / 8 world px at quantum 0.25 / 1 / 0.1 / 1.25 / 2: whole device px, at least 1', () => {
    expect(plugStemWidth(0.25)).toBe(8);
    expect(plugStemWidth(1)).toBe(8);
    expect(plugStemWidth(0.1)).toBe(10);
    expect(plugStemWidth(1.25)).toBe(8);
    expect(plugStemWidth(2)).toBe(8);
    expect(plugStemWidth(1.3027)).toBeCloseTo(10 / 1.3027, 12);
  });
});

describe('the size table rules hold across the named zooms', () => {
  const ZOOMS = [0.25, 0.5, 0.75, 1, 1.3027, 2, 2.8853387774251424, 4];
  const RATIOS = [1, 1.181793212890625, 2];

  it('every entry is at least 1 device px at zoom 0.25 and ratio 1', () => {
    for (const name of Object.keys(SIZE_TABLE) as EntryName[]) {
      expect(SIZE_TABLE[name].device(0.25, 1), name).toBeGreaterThanOrEqual(1);
    }
  });

  it('a rail or a cable is never wider than the chassis outline at the same quantum', () => {
    for (const z of ZOOMS) {
      for (const r of RATIOS) {
        const outline = SIZE_TABLE.chassisOutline.device(z, r);
        expect(SIZE_TABLE.rail.device(z, r), `rail at zoom ${z} ratio ${r}`).toBeLessThanOrEqual(outline);
        expect(SIZE_TABLE.cable.device(z, r), `cable at zoom ${z} ratio ${r}`).toBeLessThanOrEqual(outline);
      }
    }
  });

  it('the item dot is 4.8 world px across at zoom 1 and stops at 11.2, the 0.35-cell cap, at zoom 0.25', () => {
    expect(MARKER_MAX_ACROSS).toBeCloseTo(11.2, 9);
    expect(markerAcross(SIZE_TABLE.itemDot.native, 1)).toBeCloseTo(4.8, 9);
    expect(markerAcross(SIZE_TABLE.itemDot.native, 0.25)).toBeCloseTo(11.2, 9);
  });

  it('the belt cap stays 12 world px across at zoom 0.25, 0.999, 1 and 4', () => {
    for (const z of [0.25, 0.999, 1, 4]) expect(markerAcross(SIZE_TABLE.beltCap.native, z), `zoom ${z}`).toBe(12);
  });
});

// ---------------------------------------------------------------------------
// Where the overlay rings and the alert ring sit. Offsets are device px measured inward from the
// cell edge, as `chassisBand` measures them, so outward is negative.
// ---------------------------------------------------------------------------

describe('the ring bands: hover, selection and alert ring', () => {
  const ZOOMS = [0.25, 0.5, 0.75, 1, 1.3027, 2, 2.8853387774251424, 4];
  const RATIOS = [1, 1.181793212890625, 2];
  const QUANTA = ZOOMS.flatMap((z) => RATIOS.map((r) => z * r));

  it('the hover ring at quantum 1 runs from 1 to 2, touching the chassis from outside', () => {
    expect(hoverBand(1)).toEqual({ outer: 1, inner: 2 });
  });

  it('the hover ring starts where the chassis band starts and is W(1, q) wide at every named quantum', () => {
    for (const q of QUANTA) {
      const b = hoverBand(q);
      expect(b.inner, `inner at q ${q}`).toBe(chassisBand(q).outer);
      expect(b.inner - b.outer, `width at q ${q}`).toBe(W(1, q));
      expect(Number.isInteger(b.outer) && Number.isInteger(b.inner), `whole at q ${q}`).toBe(true);
    }
  });

  it('the selection outline at quantum 1 runs from 1 to 3', () => {
    expect(selectionBand(1)).toEqual({ outer: 1, inner: 3 });
  });

  it('the selection outline is W(2, q) wide on whole device px at every named quantum', () => {
    for (const q of QUANTA) {
      const b = selectionBand(q);
      expect(b.inner - b.outer, `width at q ${q}`).toBe(W(2, q));
      expect(Number.isInteger(b.outer) && Number.isInteger(b.inner), `whole at q ${q}`).toBe(true);
    }
  });

  it('the alert ring at quantum 1 runs from 4 to 2 outside the cell edge', () => {
    expect(alertRingBand(1)).toEqual({ outer: -4, inner: -2 });
  });

  it('the alert ring is W(2, q) wide, outside the cell edge, on whole device px at every named quantum', () => {
    for (const q of QUANTA) {
      const b = alertRingBand(q);
      expect(b.inner - b.outer, `width at q ${q}`).toBe(W(2, q));
      expect(b.inner, `outside the edge at q ${q}`).toBeLessThan(0);
      expect(Number.isInteger(b.outer) && Number.isInteger(b.inner), `whole at q ${q}`).toBe(true);
    }
  });

  it('at the boot quantum 1.3027 the hover ring is 2 to 3, the selection 1 to 4 and the alert ring -6 to -3', () => {
    expect(hoverBand(1.3027)).toEqual({ outer: 2, inner: 3 });
    expect(selectionBand(1.3027)).toEqual({ outer: 1, inner: 4 });
    expect(alertRingBand(1.3027)).toEqual({ outer: -6, inner: -3 });
  });

  it('a quantum of 0, NaN or Infinity gives the quantum-1 band', () => {
    for (const bad of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(hoverBand(bad)).toEqual(hoverBand(1));
      expect(selectionBand(bad)).toEqual(selectionBand(1));
      expect(alertRingBand(bad)).toEqual(alertRingBand(1));
    }
  });
});
