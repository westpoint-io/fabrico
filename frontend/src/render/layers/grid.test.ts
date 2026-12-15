import { describe, expect, it, vi } from 'vitest';

// NAV-06 grid level-of-detail (LOD) contract. This suite is GPU-free: it mocks
// `pixi.js` with tiny counting Container/Graphics fakes (the grid layer only needs
// Container + Graphics) so the minor stroke pass (1 device px at ratio 1, width 1/scale)
// can be told apart from the major stroke pass (2 device px, width 2/scale) with no real
// renderer, canvas, or
// WebGL. It pins the contract Task 2 implements: minor guide lines are omitted when
// an on-screen cell shrinks below 10px (scale * CELL < 10), while major orientation
// lines are always drawn.

vi.mock('pixi.js', () => {
  class Container {
    children: unknown[] = [];
    constructor(_opts?: unknown) {}
    addChild(...c: unknown[]): unknown {
      this.children.push(...c);
      return c[0];
    }
  }
  // Records every stroke (width + colour) and counts the point-plotting calls, so a
  // test can distinguish the minor pass from the major pass and confirm nothing is
  // plotted when a pass is skipped.
  class Graphics {
    strokes: Array<{ width: number; color: number }> = [];
    moveToCount = 0;
    lineToCount = 0;
    /** The coordinate across each line plotted since the last stroke, moved onto that stroke. */
    last = { x: 0, y: 0 };
    pending: number[] = [];
    passes: Array<{ width: number; across: number[] }> = [];
    clear(): this {
      return this;
    }
    rect(): this {
      return this;
    }
    fill(): this {
      return this;
    }
    moveTo(x: number, y: number): this {
      this.moveToCount++;
      this.last = { x, y };
      return this;
    }
    lineTo(x: number, y: number): this {
      this.lineToCount++;
      // A vertical line keeps its x and a horizontal one its y; that is the coordinate across it.
      this.pending.push(x === this.last.x ? x : y);
      return this;
    }
    stroke(opts: { width: number; color: number }): this {
      this.strokes.push(opts);
      this.passes.push({ width: opts.width, across: this.pending });
      this.pending = [];
      return this;
    }
  }
  return { Container, Graphics };
});

// Imported AFTER the mock is registered (vi.mock is hoisted, so this is safe).
const { createGridLayer } = await import('./grid.ts');

// CELL=32 (shared/geometry). Thresholds below are on-screen cell pixels = scale*CELL.

/** A minimal fake Camera exposing just what grid.redraw reads: a mutable
 *  container.scale.x and a linear screenToWorld inverse (pan 0) so the visible
 *  cell loop covers a small, deterministic column/row range. */
function fakeCam(scale: number): unknown {
  return {
    container: { scale: { x: scale } },
    screenToWorld: (sx: number, sy: number): { x: number; y: number } => ({
      x: sx / scale,
      y: sy / scale,
    }),
  };
}

/** The `lines` Graphics is the second child of the layer Container (floor is first). */
function recordedStrokes(scale: number): Array<{ width: number; color: number }> {
  const g = createGridLayer();
  const lines = (g.layer as unknown as { children: unknown[] }).children[1] as {
    strokes: Array<{ width: number; color: number }>;
    moveToCount: number;
  };
  g.redraw(fakeCam(scale) as never, 320, 320);
  return lines.strokes;
}

const EPS = 1e-9;
const hasMinor = (
  strokes: Array<{ width: number }>,
  scale: number,
): boolean => strokes.some((s) => Math.abs(s.width - 1 / scale) < EPS);
const hasMajor = (
  strokes: Array<{ width: number }>,
  scale: number,
): boolean => strokes.some((s) => Math.abs(s.width - 2 / scale) < EPS);

describe('grid LOD - minor-line hard cut (NAV-06)', () => {
  it('draws minors AND majors when a cell is >= 10px on screen (scale 0.5 -> 16px)', () => {
    const strokes = recordedStrokes(0.5);
    expect(hasMinor(strokes, 0.5)).toBe(true);
    expect(hasMajor(strokes, 0.5)).toBe(true);
  });

  it('omits minors but keeps majors when a cell is < 10px on screen (scale 0.25 -> 8px)', () => {
    const strokes = recordedStrokes(0.25);
    expect(hasMinor(strokes, 0.25)).toBe(false);
    expect(hasMajor(strokes, 0.25)).toBe(true);
  });

  it('draws minors at the exact threshold (scale 0.3125 -> 10px, >= is inclusive)', () => {
    const strokes = recordedStrokes(0.3125);
    expect(hasMinor(strokes, 0.3125)).toBe(true);
    expect(hasMajor(strokes, 0.3125)).toBe(true);
  });
});

describe('grid lines sit on whole device pixels', () => {
  type Pass = { width: number; across: number[] };
  const passesAt = (scale: number, dpr: number): Pass[] => {
    const g = createGridLayer();
    const lines = (g.layer as unknown as { children: unknown[] }).children[1] as { passes: Pass[] };
    g.redraw(fakeCam(scale) as never, 640, 640, dpr);
    return lines.passes;
  };
  const near = (v: number): boolean => Math.abs(v - Math.round(v)) < 1e-6;

  // The board is antialiased, so a line with an edge between device pixels reads as two dimmer
  // columns instead of one line in its colour. Each line's width is a whole number of device px
  // and both its edges land on pixel boundaries, at the three ratios the capture set boots and
  // at whole and fractional zooms.
  for (const dpr of [1, 1.181793212890625, 2]) {
    for (const scale of [0.5, 0.75, 1, 1.3028, 2]) {
      it(`ratio ${dpr}, zoom ${scale}: minor and major lines are whole device px with both edges on pixel boundaries`, () => {
        const q = scale * dpr;
        const passes = passesAt(scale, dpr);
        expect(passes.length).toBe(2);
        const [minor, major] = passes;
        expect(minor.width * q).toBeCloseTo(Math.max(1, Math.round(dpr)), 9);
        expect(major.width * q).toBeCloseTo(Math.max(1, Math.round(1.5 * dpr)), 9);
        for (const pass of passes) {
          const half = (pass.width * q) / 2;
          expect(pass.across.length).toBeGreaterThan(0);
          for (const across of pass.across) {
            expect(near(across * q - half) && near(across * q + half), `edge of a line at ${across} on whole device px`).toBe(true);
          }
        }
      });
    }
  }
});
