// Glyph legs on whole device pixels with the one-pixel floor.
//
// Reads the shipped SVG text off disk the way the asset tests do, so a change to the art moves
// these cases with it. Every width and edge below is in device px: author units times
// `k = quantum * fitScale`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  glyphCommands,
  parseGlyphPaths,
  parseParts,
  type GlyphCommand,
  type GlyphRect,
} from './glyphGeometry.ts';
import { W } from './sizeTable.ts';
import { GlyphContextCache, getGlyphContext } from './svgAssets.ts';

const ASSET_DIR = join(import.meta.dirname, 'assets');
const read = (name: string): string => readFileSync(join(ASSET_DIR, `${name}.svg`), 'utf8');

const FACTORY = parseGlyphPaths(read('factory'));
const ROUTER = parseGlyphPaths(read('router'));

/** Boot zoom at ratio 1, the ratio-1.18 boot quantum and the full-screen boot quantum. */
const BOOT_Q = 1.3027;
const FRACTIONAL_DPR = 1.181793212890625;
const FULLSCREEN_BOOT_Q = 2.8853387774251424;

const rects = (cmds: readonly GlyphCommand[]): GlyphRect[] => cmds.filter((c): c is GlyphRect => c.kind === 'rect');

/** A rect's width across its leg, in device px. */
const across = (r: GlyphRect, k: number): number => (r.orient === 'H' ? r.h : r.w) * k;

/** Is `v` within float noise of a whole number? */
const whole = (v: number): boolean => Math.abs(v - Math.round(v)) < 1e-6;

describe('parseGlyphPaths', () => {
  it('reads each path of the Factory: part, absolute points, fill none, stroke and its width', () => {
    expect(FACTORY).toHaveLength(2);
    expect(FACTORY[0]).toMatchObject({ part: 'brace-left', fill: null, stroke: '#b0bacb', strokeWidth: 2 });
    expect(FACTORY[0].subpaths).toEqual([
      {
        points: [
          [44, 26],
          [32, 26],
          [32, 44],
          [24, 44],
          [24, 52],
          [32, 52],
          [32, 70],
          [44, 70],
        ],
        closed: false,
      },
    ]);
  });

  it('reads a closed diagonal stroke and a closed fill off the Router', () => {
    expect(ROUTER[0]).toMatchObject({ part: 'diamond', fill: null, stroke: '#b0bacb', strokeWidth: 2 });
    expect(ROUTER[0].subpaths[0].closed).toBe(true);
    expect(ROUTER[1]).toMatchObject({ part: 'switch', fill: '#b0bacb', stroke: null });
    expect(ROUTER[1].subpaths[0].points).toEqual([
      [28, 44],
      [36, 44],
      [36, 52],
      [28, 52],
    ]);
  });

  it('reads commands written with no space before the number', () => {
    const svg = '<svg viewBox="0 0 32 32"><path data-part="frame" d="M3 3 H29 V29 H3 Z" fill="none" stroke="#b0bacb" stroke-width="2" /></svg>';
    expect(parseGlyphPaths(svg)[0].subpaths[0]).toEqual({
      points: [
        [3, 3],
        [29, 3],
        [29, 29],
        [3, 29],
      ],
      closed: true,
    });
  });

  it('throws on a command other than M, H, V, L or Z, naming the path', () => {
    const curve = '<svg viewBox="0 0 32 32"><path data-part="arc" d="M 4 4 C 8 8 12 8 16 4" fill="none" stroke="#b0bacb" stroke-width="2" /></svg>';
    expect(() => parseGlyphPaths(curve)).toThrow(/arc.*C/);
    const relative = '<svg viewBox="0 0 32 32"><path data-part="step" d="M 4 4 h 8" fill="none" stroke="#b0bacb" stroke-width="2" /></svg>';
    expect(() => parseGlyphPaths(relative)).toThrow(/step/);
  });

  it('ignores paths quoted in the header comment', () => {
    const svg = '<!-- <path data-part="ghost" d="M 0 0 H 9" /> --><svg viewBox="0 0 32 32"><path data-part="real" d="M 2 2 H 8" fill="none" stroke="#b0bacb" stroke-width="2" /></svg>';
    expect(parseGlyphPaths(svg).map((p) => p.part)).toEqual(['real']);
    expect(parseParts(svg).map((p) => p.part)).toEqual(['real']);
  });
});

describe('glyphCommands: Factory legs on whole device pixels', () => {
  it('at quantum 1 and fit 1 draws every leg 2 px wide on the authored centreline (identity)', () => {
    const cmds = glyphCommands(FACTORY, 1, 1);
    const legs = rects(cmds);
    expect(legs).toHaveLength(14);
    for (const r of legs) expect(across(r, 1)).toBe(2);
    // brace-left's first leg: H at y 26 from the open end at 44 to the corner at 32. Edges 25 and
    // 27, the butt end at 44 and the miter corner square out to 31.
    expect(legs[0]).toMatchObject({ orient: 'H', x: 31, y: 25, w: 13, h: 2 });
    // Its first vertical leg at x 32, edges 31 and 33, corner squares at both ends.
    expect(legs[1]).toMatchObject({ orient: 'V', x: 31, y: 25, w: 2, h: 20 });
  });

  it(`at quantum ${BOOT_Q} every leg is W(2, q) = 3 px wide and every edge lands on a whole device pixel`, () => {
    const k = BOOT_Q;
    expect(W(2, k)).toBe(3);
    for (const r of rects(glyphCommands(FACTORY, 1, k))) {
      expect(across(r, k)).toBeCloseTo(3, 9);
      for (const edge of [r.x, r.y, r.x + r.w, r.y + r.h]) expect(whole(edge * k), `edge ${edge} x ${k}`).toBe(true);
    }
  });

  it('at quantum 0.5 every leg takes the one-pixel floor, and legs meeting at a corner share its square', () => {
    const k = 0.5;
    const legs = rects(glyphCommands(FACTORY, 1, k));
    for (const r of legs) {
      expect(across(r, k)).toBeCloseTo(1, 9);
      for (const edge of [r.x, r.y, r.x + r.w, r.y + r.h]) expect(whole(edge * k)).toBe(true);
    }
    // Consecutive legs of one brace meet at a corner. The corner's device pixel is inside both.
    const covers = (r: GlyphRect, px: number, py: number) => r.x * k <= px && px + 1 <= (r.x + r.w) * k + 1e-9 && r.y * k <= py && py + 1 <= (r.y + r.h) * k + 1e-9;
    for (const brace of [legs.slice(0, 7), legs.slice(7)]) {
      for (let i = 0; i + 1 < brace.length; i++) {
        const a = brace[i];
        const b = brace[i + 1];
        const v = a.orient === 'V' ? a : b;
        const h = a.orient === 'H' ? a : b;
        const px = Math.round(v.x * k);
        const py = Math.round(h.y * k);
        expect(covers(a, px, py) && covers(b, px, py), `corner ${i} of ${a.part}`).toBe(true);
      }
    }
  });

  it('gives every leg of one glyph the same width at the fractional-ratio and full-screen quanta', () => {
    for (const k of [FRACTIONAL_DPR * BOOT_Q, FULLSCREEN_BOOT_Q, FRACTIONAL_DPR * FULLSCREEN_BOOT_Q, 2 * BOOT_Q]) {
      const widths = rects(glyphCommands(FACTORY, 1, k)).map((r) => Math.round(across(r, k) * 1e6) / 1e6);
      expect(new Set(widths).size, `quantum ${k}`).toBe(1);
      expect(widths[0]).toBe(W(2, k));
    }
  });

  it('scales the leg width with the fit scale, still on whole device pixels', () => {
    // A Factory shrunk into a 1x1 footprint draws at fit 1/3.
    const fit = 1 / 3;
    const q = 2 * BOOT_Q;
    const k = q * fit;
    for (const r of rects(glyphCommands(FACTORY, fit, q))) {
      expect(across(r, k)).toBeCloseTo(W(2 * fit, q), 9);
      for (const edge of [r.x, r.y, r.x + r.w, r.y + r.h]) expect(whole(edge * k)).toBe(true);
    }
  });

  it('with a quantum of 0, NaN or Infinity returns the quantum-1 geometry', () => {
    const at1 = glyphCommands(FACTORY, 1, 1);
    for (const bad of [0, Number.NaN, Number.POSITIVE_INFINITY, -2]) expect(glyphCommands(FACTORY, 1, bad)).toEqual(at1);
  });
});

describe('glyphCommands: fills and diagonals', () => {
  it("snaps the Router's switch square so its four corners land on whole device pixels", () => {
    for (const k of [1, BOOT_Q, FRACTIONAL_DPR * BOOT_Q, FULLSCREEN_BOOT_Q, 0.5]) {
      const fill = glyphCommands(ROUTER, 1, k).find((c) => c.kind === 'polygon');
      expect(fill, `quantum ${k}`).toBeDefined();
      if (fill?.kind !== 'polygon') throw new Error('no fill');
      expect(fill.points).toHaveLength(8);
      for (const v of fill.points) expect(whole(v * k), `corner coordinate ${v} at quantum ${k}`).toBe(true);
    }
  });

  it("keeps the Router's diamond on its authored corners at quantum 1 and strokes it at the floored width", () => {
    const at1 = glyphCommands(ROUTER, 1, 1).find((c) => c.kind === 'polyline');
    if (at1?.kind !== 'polyline') throw new Error('no diagonal stroke');
    expect(at1.points).toEqual([32, 24, 54, 48, 32, 72, 10, 48]);
    expect(at1.closed).toBe(true);
    expect(at1.width).toBe(2);
    for (const k of [0.5, BOOT_Q, FULLSCREEN_BOOT_Q]) {
      const d = glyphCommands(ROUTER, 1, k).find((c) => c.kind === 'polyline');
      if (d?.kind !== 'polyline') throw new Error('no diagonal stroke');
      expect(d.width * k, `quantum ${k}`).toBeCloseTo(W(2, k), 9);
      // Each corner moves by less than one device pixel from where it was authored.
      d.points.forEach((v, i) => expect(Math.abs(v - at1.points[i]) * k).toBeLessThan(1));
    }
  });

  it('keeps the colour the file authors on every command', () => {
    for (const c of [...glyphCommands(FACTORY, 1, BOOT_Q), ...glyphCommands(ROUTER, 1, BOOT_Q)]) expect(c.color).toBe('#b0bacb');
  });
});

describe('the quantum-lived glyph context cache', () => {
  it('hands out one context per subject and fit at a quantum, and plots a new generation on a quantum change', () => {
    const cache = new GlyphContextCache();
    const a = getGlyphContext('factory', 1, 1, cache);
    expect(getGlyphContext('factory', 1, 1, cache)).toBe(a);
    const b = getGlyphContext('factory', 1 / 3, 1, cache);
    expect(b).not.toBe(a);
    expect(cache.size).toBe(2);
    const c = getGlyphContext('factory', 1, BOOT_Q, cache);
    expect(c).not.toBe(a);
    // The old generation is set aside, not freed, until the caller has rebound every glyph.
    expect(cache.size).toBe(1);
    expect(cache.live).toBe(3);
    expect(a.destroyed).toBe(false);
    cache.releaseStale();
    expect(a.destroyed).toBe(true);
    expect(b.destroyed).toBe(true);
    expect(c.destroyed).toBe(false);
    expect(cache.live).toBe(1);
  });

  it('plots the geometry glyphCommands gives, one instruction per command', () => {
    const cache = new GlyphContextCache();
    const ctx = getGlyphContext('router', 1, BOOT_Q, cache);
    expect(ctx.instructions.length).toBe(glyphCommands(ROUTER, 1, BOOT_Q).length);
  });
});
