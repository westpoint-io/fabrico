// boardMeasure.test.ts - the board capture set's measurer, run over images built in code.
//
// Every case builds a small capture with one machine outline drawn on the board floor, measures
// it with the same functions the capture set runs, and checks two things: the defect it plants is
// reported, and its clean twin passes. That pair is what keeps the measurer from becoming a check
// that can't fail: a reader that returned 3 for every side, or skipped every line, would pass the
// clean twins and fail the defect cases here.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CELL } from '../../shared/geometry';
import { state_tag } from '../protocol/kinds';
import { FAULT_PORT } from '../protocol/ports';
import { chassisInk } from '../render/layers/machineChassis';
import { LOCKED_SKIN } from '../render/synth/skins/locked';
import {
  AA_ON_TOLERANCE,
  CORE_MIN,
  FRINGE_MIN,
  NUB_ALONG_REACH_PX,
  captureMasks,
  coverageOf,
  factoryGlyph,
  gradeBeltBand,
  gradeBeltDash,
  gradeCapInCell,
  gradeCell,
  gradeDotInCell,
  gradeFaultRing,
  gradeGlyphStrokes,
  gradeAlertRing,
  gradeOutlineSides,
  gradeOverlayRings,
  gradeRailVsOutline,
  isBandRailBlend,
  liveAntialias,
  measureAlertRing,
  measureBeltBand,
  measureBeltDash,
  measureCapWidth,
  measureCapture,
  measureDotWidth,
  measureFaultRing,
  measureGlyphStrokes,
  measureOverlayRings,
  measureRailWidth,
  measureTile,
  measureTileProperties,
  outlineBandFor,
  outlineClearOfChrome,
  outlineWidthOf,
  outlinesForCell,
  readSampleLine,
  type GlyphLegRow,
  type GlyphSegment,
  type MachineOutline,
  type OverlaySidesRow,
  type RotateRingRow,
  type Rgb,
  type SideName,
  type TileRecord,
} from '../../e2e-live/support/boardMeasure';
import type { DecodedImage } from '../../e2e-live/support/canvasDots';
import type { CaptureBelt, CaptureFacts, CaptureNode } from '../../e2e-live/support/captureFacts';
import type { CaptureCell } from '../../e2e-live/support/captureMatrix';
import {
  DECLARED_DEFECTS,
  assertDeclaredRowsMatchCells,
  checkDeclared,
  runGradeCell,
  type DeclaredDefect,
} from '../../e2e-live/support/captureDefects';
import {
  CAPTURE_BOOT_CEILING_MS,
  CAPTURE_BOOTS,
  CAPTURE_GLOBAL_TIMEOUT_MS,
  CAPTURE_OTHER_SHARE_MS,
  PROPERTY_IDS,
  bootId,
  captureBootCeilingMs,
  captureLimitProblems,
  capturePassFor,
  gradingCells,
  type PropertyId,
} from '../../e2e-live/support/captureMatrix';

const FLOOR = 0x1b1f27;
const IDLE_INK = chassisInk(state_tag.IDLE, LOCKED_SKIN);
const SIZE = 128;

const rgb = (c: number): Rgb => [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff];
const grey = (v: number): number => (v << 16) | (v << 8) | v;

function blank(width = SIZE, height = width): DecodedImage {
  const data = new Uint8Array(width * height * 4);
  const [r, g, b] = rgb(FLOOR);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function paint(img: DecodedImage, x: number, y: number, colour: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  [img.data[i], img.data[i + 1], img.data[i + 2]] = rgb(colour);
}

function fillRect(img: DecodedImage, x0: number, y0: number, x1: number, y1: number, colour: number): void {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) paint(img, x, y, colour);
}

/**
 * A 2x2 machine on cells (1,1) to (2,2), camera at scale 1 with no pan, ratio 1. Its footprint is
 * world px 32 to 96 on both axes; the chassis band sits 2 to 5 px inside each edge, so its
 * pixels are 34, 35, 36 on the left and top and 91, 92, 93 on the right and bottom.
 */
const NODE: CaptureNode = {
  id: 1,
  kind: 2,
  state: state_tag.IDLE,
  cells: [
    [1, 1],
    [2, 1],
    [1, 2],
    [2, 2],
  ],
  ports: [],
  isLabel: false,
  glyph: null,
};

function facts(over: Partial<CaptureFacts> = {}): CaptureFacts {
  return {
    dpr: 1,
    backing: { width: SIZE, height: SIZE },
    client: { width: SIZE, height: SIZE },
    clientRect: { left: 0, top: 0, width: SIZE, height: SIZE },
    camera: { x: 0, y: 0, scale: 1 },
    tick: 0,
    nodes: [NODE],
    panels: [],
    gl: { antialias: false, samples: 0 },
    cables: [],
    itemDots: [],
    labelWords: [],
    alertRings: [],
    belts: [],
    ...over,
  };
}

/**
 * Paint a square outline from the outer pixel `o` to the far outer pixel `f` on both axes, each
 * side drawn as `profile` (pixel values from the outer edge inward). `override` swaps one side's
 * profile.
 */
function outline(img: DecodedImage, profile: number[], override: Partial<Record<SideName, number[]>> = {}, o = 34, f = 93): void {
  const sideProfile = (s: SideName) => override[s] ?? profile;
  for (let along = o; along <= f; along++) {
    sideProfile('left').forEach((c, k) => paint(img, o + k, along, c));
    sideProfile('right').forEach((c, k) => paint(img, f - k, along, c));
    sideProfile('top').forEach((c, k) => paint(img, along, o + k, c));
    sideProfile('bottom').forEach((c, k) => paint(img, along, f - k, c));
  }
}

const SOLID3 = [IDLE_INK, IDLE_INK, IDLE_INK];
const AA_OFF_AT_1: CaptureCell = { dpr: 1, aa: 'off', zoom: 1 };
const AA_ON_AT_1: CaptureCell = { dpr: 1, aa: 'shipped', zoom: 1 };
const AA_ON_AT_2: CaptureCell = { dpr: 1, aa: 'shipped', zoom: 2 };

function measure(img: DecodedImage, f: CaptureFacts = facts()): MachineOutline[] {
  return measureCapture(img, f);
}

function coresOf(m: MachineOutline): Record<SideName, number | null> {
  const out = {} as Record<SideName, number | null>;
  for (const [side, s] of Object.entries(m.sides) as [SideName, MachineOutline['sides'][SideName]][]) out[side] = s.measured ? s.core : null;
  return out;
}

describe('coverage and one sample line', () => {
  it('reads coverage 0 on the floor, 1 on the ink and the blend in between', () => {
    expect(coverageOf(rgb(FLOOR), rgb(FLOOR), rgb(IDLE_INK))).toBe(0);
    expect(coverageOf(rgb(IDLE_INK), rgb(FLOOR), rgb(IDLE_INK))).toBe(1);
    expect(coverageOf(rgb(grey(110)), rgb(FLOOR), rgb(IDLE_INK))).toBeGreaterThan(FRINGE_MIN);
    expect(coverageOf(rgb(grey(110)), rgb(FLOOR), rgb(IDLE_INK))).toBeLessThan(CORE_MIN);
  });

  it('reads the antialiased edge row 110/188/188/110 as a core of 2 and a fringe of 2', () => {
    const line = [FLOOR, FLOOR, grey(110), grey(188), grey(188), grey(110), FLOOR, FLOOR].map(rgb);
    const r = readSampleLine(line);
    expect(r).toMatchObject({ ok: true, core: 2, fringe: 2 });
    // Its crisp twin: the same width with no grey reads a core of 3 and no fringe.
    expect(readSampleLine([FLOOR, FLOOR, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: true, core: 3, fringe: 0 });
  });

  it('refuses a line with no stroke on it rather than reading a width of 0', () => {
    expect(readSampleLine([FLOOR, FLOOR, FLOOR, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: false });
  });

  it('refuses a line with other ink beside the stroke, and reads its clean twin', () => {
    // One pixel of another shape, a floor pixel, then the 3 px stroke.
    expect(readSampleLine([FLOOR, IDLE_INK, FLOOR, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: false });
    expect(readSampleLine([FLOOR, FLOOR, FLOOR, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: true, core: 3 });
  });

  it('refuses a stroke touched by a pixel of another colour, such as a cable terminal', () => {
    const cyan = LOCKED_SKIN.palette.accents.electric;
    expect(readSampleLine([FLOOR, FLOOR, cyan, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: false });
    expect(readSampleLine([FLOOR, FLOOR, FLOOR, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: true, core: 3 });
  });

  it('refuses a line whose two ends differ by more than the grid lines do, such as a dim rail end', () => {
    expect(readSampleLine([grey(0x60), FLOOR, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: false });
    // The board's major grid line at the end is allowed: it is floor, not a shape.
    expect(readSampleLine([0x3b4250, FLOOR, IDLE_INK, IDLE_INK, IDLE_INK, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: true, core: 3 });
  });

  it('reads a minor grid line crossing the sample line as no stroke, not as a 1 px outline', () => {
    expect(readSampleLine([FLOOR, FLOOR, 0x2a2f3a, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: false });
  });

  it('refuses a line with ink at both ends rather than reading the dark gap between as the stroke', () => {
    // A glyph inside and a nub outside, both in the outline's ink, with 2 px of floor between.
    expect(readSampleLine([IDLE_INK, IDLE_INK, FLOOR, FLOOR, IDLE_INK, IDLE_INK].map(rgb))).toMatchObject({ ok: false });
    expect(readSampleLine([FLOOR, IDLE_INK, IDLE_INK, FLOOR, FLOOR, FLOOR].map(rgb))).toMatchObject({ ok: true, core: 2 });
  });
});

describe('outline sides, antialiasing off', () => {
  it('reads a 3 px outline as a core of 3 on all four sides, and the grade passes', () => {
    const img = blank();
    outline(img, SOLID3);
    const [m] = measure(img);
    expect(coresOf(m)).toEqual({ top: 3, right: 3, bottom: 3, left: 3 });
    expect(gradeOutlineSides([m], AA_OFF_AT_1, false).offenders).toEqual([]);
  });

  it('fails the same outline with its right side 2 px, naming the right side', () => {
    const img = blank();
    outline(img, SOLID3, { right: [FLOOR, IDLE_INK, IDLE_INK] });
    const [m] = measure(img);
    expect(coresOf(m)).toEqual({ top: 3, right: 2, bottom: 3, left: 3 });
    const g = gradeOutlineSides([m], AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['1:right']);
    expect(g.offenders[0]).toMatchObject({ unmeasured: false });
    expect(g.offenders[0].text).toContain('right 2');
  });

  it('passes four equal 3 px sides at quantum 1 and fails them at quantum 1.3027, where the table width is 4, naming every side', () => {
    const img = blank();
    outline(img, SOLID3);
    const [m] = measure(img);
    expect(m.quantum).toBe(1);
    expect(gradeOutlineSides([m], AA_OFF_AT_1, false).offenders).toEqual([]);
    const atBoot = gradeOutlineSides([{ ...m, quantum: 1.3027 }], AA_OFF_AT_1, false);
    expect(atBoot.offenders.map((o) => o.key)).toEqual(['1:top', '1:right', '1:bottom', '1:left']);
    expect(atBoot.offenders.every((o) => !o.unmeasured && o.text.includes('core 3 off the table width 4'))).toBe(true);
  });

  it('passes four equal 4 px sides with no fringe at quantum 1.3027', () => {
    const side = { measured: true as const, core: 4, fringe: 0, effective: 4, lines: 5, skipped: 0 };
    const m: MachineOutline = { nodeId: 1, kind: 2, quantum: 1.3027, sides: { top: side, right: side, bottom: side, left: side } };
    expect(gradeOutlineSides([m], AA_OFF_AT_1, false).offenders).toEqual([]);
  });

  it('finds the ink per line, so a working, faulted or backed-up machine measures the same as an idle one', () => {
    for (const state of [state_tag.IDLE, state_tag.WORKING, state_tag.FAULTED, state_tag.BACKED_UP]) {
      const ink = chassisInk(state, LOCKED_SKIN);
      const img = blank();
      outline(img, [ink, ink, ink]);
      const [m] = measure(img, facts({ nodes: [{ ...NODE, state }] }));
      expect(coresOf(m), `state ${state}`).toEqual({ top: 3, right: 3, bottom: 3, left: 3 });
      expect(gradeOutlineSides([m], AA_OFF_AT_1, false).offenders, `state ${state}`).toEqual([]);
      // The defect twin in the same colour: one side a pixel thinner fails.
      const thin = blank();
      outline(thin, [ink, ink, ink], { bottom: [FLOOR, ink, ink] });
      expect(gradeOutlineSides(measure(thin, facts({ nodes: [{ ...NODE, state }] })), AA_OFF_AT_1, false).offenders, `state ${state}`).toHaveLength(1);
    }
  });
});

describe('outline sides, antialiasing on', () => {
  const EDGE = [grey(110), grey(188), grey(188), grey(110)];

  it('fails the 110/188/188/110 edge at zoom 1 on its fringe, and passes it at zoom 2 with equal effective widths', () => {
    const img = blank();
    outline(img, EDGE);
    const results = measure(img);
    const [m] = results;
    expect(coresOf(m)).toEqual({ top: 2, right: 2, bottom: 2, left: 2 });
    const atOne = gradeOutlineSides(results, AA_ON_AT_1, true);
    expect(atOne.offenders.map((o) => o.key)).toEqual(['1:top', '1:right', '1:bottom', '1:left']);
    expect(atOne.offenders.every((o) => !o.unmeasured && o.text.includes('grey fringe'))).toBe(true);
    expect(gradeOutlineSides(results, AA_ON_AT_2, true).offenders).toEqual([]);
  });

  /** One machine whose sides measured these effective widths, with no fringe. */
  function withEffective(widths: Record<SideName, number>): MachineOutline {
    const side = (effective: number) => ({ measured: true as const, core: 3, fringe: 0, effective, lines: 5, skipped: 0 });
    return { nodeId: 1, kind: 2, quantum: 1, sides: { top: side(widths.top), right: side(widths.right), bottom: side(widths.bottom), left: side(widths.left) } };
  }

  it(`passes effective widths spread by exactly ${AA_ON_TOLERANCE} px and fails a spread of 0.26 px`, () => {
    expect(AA_ON_TOLERANCE).toBe(0.25);
    expect(gradeOutlineSides([withEffective({ top: 3, right: 3, bottom: 3, left: 3.25 })], AA_ON_AT_2, true).offenders).toEqual([]);
    const over = gradeOutlineSides([withEffective({ top: 3, right: 3, bottom: 3, left: 3.26 })], AA_ON_AT_2, true);
    expect(over.offenders.map((o) => o.key)).toEqual(['1:left']);
    expect(over.offenders[0].text).toContain('spread 0.26');
  });
});

describe('what the measurer refuses to read', () => {
  it('masks the one sample line a port-nub disc touches, measures the side from its other lines, and keeps the core at 3', () => {
    const band = outlineBandFor(facts(), NODE).sides.find((s) => s.side === 'right');
    if (band === undefined) throw new Error('no right side');
    const row = band.lines[Math.floor(band.lines.length / 2)];
    const clean = blank();
    outline(clean, SOLID3);
    const cleanRight = measure(clean)[0].sides.right;
    expect(cleanRight).toMatchObject({ measured: true, core: 3, skipped: 0 });

    // A disc of the outline's own ink, touching the right side's outer edge on that one row only.
    const img = blank();
    outline(img, SOLID3);
    paint(img, 94, row, IDLE_INK);
    fillRect(img, 95, row, 100, row, IDLE_INK);
    const right = measure(img)[0].sides.right;
    expect(right).toMatchObject({ measured: true, core: 3, skipped: 1, lines: band.lines.length - 1 });
  });

  it("keeps sample lines off a port nub's reach along its side, and leaves the side lines elsewhere", () => {
    // A port on cell (2,1)'s east edge: its nub sits on the right side at world y 48.
    const withPort: CaptureNode = { ...NODE, ports: [{ index: 0, cell_x: 2, cell_y: 1, side: 1, role: 0 }] };
    const right = outlineBandFor(facts({ nodes: [withPort] }), withPort).sides.find((s) => s.side === 'right');
    const bare = outlineBandFor(facts(), NODE).sides.find((s) => s.side === 'right');
    if (right === undefined || bare === undefined) throw new Error('no right side');
    expect(bare.lines.some((y) => Math.abs(y + 0.5 - 48) < NUB_ALONG_REACH_PX)).toBe(true);
    expect(right.lines.length).toBeGreaterThan(0);
    expect(right.lines.filter((y) => Math.abs(y + 0.5 - 48) < NUB_ALONG_REACH_PX)).toEqual([]);
  });

  it('reads a side that a chrome panel covers entirely as not measured, and the grade lists it', () => {
    const img = blank();
    outline(img, SOLID3);
    const covered = facts({ panels: [{ left: 80, top: 0, width: 48, height: SIZE }] });
    const [m] = measure(img, covered);
    expect(m.sides.right.measured).toBe(false);
    expect(m.sides.left.measured).toBe(true);
    const g = gradeOutlineSides([m], AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => [o.key, o.unmeasured])).toEqual([['1:right', true]]);
    expect(g.offenders[0].text).toMatch(/right: not measured .*a chrome panel/);
    // The clean twin: the same capture with no panel grades clean.
    expect(gradeOutlineSides(measure(img), AA_OFF_AT_1, false).offenders).toEqual([]);
  });

  it('reads an image with no outline at the expected place as not measured on every side, never as a width of 0', () => {
    const [m] = measure(blank());
    expect(Object.values(m.sides).map((s) => s.measured)).toEqual([false, false, false, false]);
    const g = gradeOutlineSides([m], AA_OFF_AT_1, false);
    expect(g.offenders).toHaveLength(4);
    expect(g.offenders.every((o) => o.unmeasured && o.text.includes('not measured'))).toBe(true);
    // An outline drawn somewhere else is no better: still nothing at the expected place.
    const moved = blank();
    outline(moved, SOLID3, {}, 5, 30);
    expect(Object.values(measure(moved)[0].sides).every((s) => !s.measured)).toBe(true);
  });

  it('grades a capture with no machine in it as an offender', () => {
    expect(gradeOutlineSides([], AA_OFF_AT_1, false).offenders).toEqual([
      { key: 'capture:no-machine', unmeasured: true, kinds: ['unmeasured'], text: 'no machine was measured in this capture' },
    ]);
  });
});

describe('masks built from the capture facts', () => {
  it('masks a cable from its polyline and stroke width, so a side the cable runs along is not measured', () => {
    // A cable running down the right side's band. The capture shows the outline (the cable is not
    // painted), so only the mask can keep these lines out.
    const img = blank();
    outline(img, SOLID3);
    const f = facts({ cables: [[{ x: 91, y: 0 }, { x: 91, y: SIZE }]] });
    const masks = captureMasks(f);
    expect(masks.some((m) => m.what === 'a cable' && m.x0 <= 90 && m.x1 >= 93)).toBe(true);
    const [m] = measure(img, f);
    expect(m.sides.right).toMatchObject({ measured: false });
    expect(m.sides.right.measured === false && m.sides.right.reason).toContain('a cable');
    expect(m.sides.left.measured).toBe(true);
  });

  it('masks item dots, label words, label nodes and alert rings', () => {
    const label: CaptureNode = { id: 9, kind: 11, state: 0, cells: [[3, 0]], ports: [], isLabel: true, glyph: null };
    const f = facts({
      nodes: [NODE, label],
      itemDots: [{ x: 10, y: 10 }],
      labelWords: [{ left: 100, top: 100, width: 20, height: 10 }],
      alertRings: [{ x: 64, y: 100 }],
    });
    const whats = captureMasks(f).map((m) => m.what);
    expect(whats).toEqual(expect.arrayContaining(['an item dot', 'label words', 'a label', 'an alert ring']));
    const dot = captureMasks(f).find((m) => m.what === 'an item dot');
    expect(dot !== undefined && dot.x0 < 10 && dot.x1 > 10 && dot.y0 < 10 && dot.y1 > 10).toBe(true);
    const lab = captureMasks(f).find((m) => m.what === 'a label');
    // The label box as drawn: its 2 px border sits on the 4 px inset, so its ink starts 3 px inside
    // the cell, and the mask reaches one device px past that.
    expect(lab).toMatchObject({ x0: 3 * CELL + 2, y0: 2, x1: 4 * CELL - 2, y1: CELL - 2 });
    // An alert ring over the bottom side masks it, so the side reads not measured.
    const img = blank();
    outline(img, SOLID3);
    const ringed = measure(img, facts({ alertRings: [{ x: 64, y: 91 }, { x: 44, y: 91 }, { x: 84, y: 91 }] }))[0];
    expect(ringed.sides.bottom.measured).toBe(false);
    expect(ringed.sides.top.measured).toBe(true);
  });
});

describe('tiles: each machine is graded in the first tile that holds its whole outline', () => {
  const SECOND: CaptureNode = { ...NODE, id: 2, cells: [[0, 3]] };
  const wholeImage = { width: SIZE, height: SIZE };

  it('calls an outline clear only when its band and sample margin lie on the canvas and off every panel', () => {
    expect(outlineClearOfChrome(facts(), NODE, wholeImage)).toBe(true);
    // A toolbar over the top 34 px reaches the band's outer edge at 34 less the 2 px margin.
    expect(outlineClearOfChrome(facts({ panels: [{ left: 0, top: 0, width: SIZE, height: 34 }] }), NODE, wholeImage)).toBe(false);
    // Its clean twin: a toolbar that stops well short of the band.
    expect(outlineClearOfChrome(facts({ panels: [{ left: 0, top: 0, width: SIZE, height: 20 }] }), NODE, wholeImage)).toBe(true);
    // Panned so the machine's right side runs past the canvas edge.
    expect(outlineClearOfChrome(facts({ camera: { x: 40, y: 0, scale: 1 } }), NODE, wholeImage)).toBe(false);
    // A canvas narrower than the image: the machine is in the image but not on the canvas.
    expect(outlineClearOfChrome(facts({ clientRect: { left: 0, top: 0, width: 90, height: SIZE } }), NODE, wholeImage)).toBe(false);
    // The status strip hanging over the band counts as chrome too, and its clean twin stops short.
    expect(outlineClearOfChrome(facts({ overlays: [{ left: 60, top: 0, width: 40, height: 34 }] }), NODE, wholeImage)).toBe(false);
    expect(outlineClearOfChrome(facts({ overlays: [{ left: 60, top: 0, width: 40, height: 20 }] }), NODE, wholeImage)).toBe(true);
  });

  it('leaves a machine under a panel out of the tile, and keeps the clear one', () => {
    const img = blank();
    outline(img, SOLID3);
    const f = facts({ nodes: [NODE, SECOND], panels: [{ left: 0, top: 96, width: 40, height: 32 }] });
    expect(measureTile(img, f).map((m) => m.nodeId)).toEqual([1]);
  });

  it('takes each machine from the first tile that measured it and names a machine no tile held', () => {
    const img = blank();
    outline(img, SOLID3);
    const [clean] = measure(img);
    const thin = blank();
    outline(thin, SOLID3, { right: [IDLE_INK, IDLE_INK] });
    const [thinOne] = measure(thin);
    const scene = [
      { nodeId: 1, kind: 2 },
      { nodeId: 2, kind: 2 },
      { nodeId: 3, kind: 7 },
    ];
    const tiles = [
      { scene, outlines: [{ ...clean, nodeId: 1 }] },
      { scene, outlines: [{ ...thinOne, nodeId: 1 }, { ...clean, nodeId: 2 }] },
    ];
    const { outlines, neverClear } = outlinesForCell(tiles);
    // Machine 1 comes from tile 0 (clean), not tile 1 (thin); machine 2 from tile 1.
    expect(outlines.map((o) => o.nodeId)).toEqual([1, 2]);
    expect(coresOf(outlines[0]).right).toBe(3);
    expect(neverClear).toEqual([{ nodeId: 3, kind: 7 }]);
    const g = gradeOutlineSides(outlines, AA_OFF_AT_1, false, neverClear);
    expect(g.offenders.map((o) => [o.key, o.unmeasured])).toEqual([['3:never-clear', true]]);
    expect(g.offenders[0].text).toContain('machine 3 (kind 7): never clear of chrome');
    // Swapping the tile order makes the thin outline the one graded.
    const swapped = outlinesForCell([tiles[1], tiles[0]]);
    expect(coresOf(swapped.outlines[0]).right).toBe(2);
    expect(gradeOutlineSides(swapped.outlines, AA_OFF_AT_1, false, swapped.neverClear).offenders.map((o) => o.key)).toEqual(['1:right', '3:never-clear']);
  });

  it('grades a cell whose every machine was never clear as offenders, not as an empty pass', () => {
    const { outlines, neverClear } = outlinesForCell([{ scene: [{ nodeId: 4, kind: 2 }], outlines: [] }]);
    expect(outlines).toEqual([]);
    expect(gradeOutlineSides(outlines, AA_OFF_AT_1, false, neverClear).offenders.map((o) => o.text)).toEqual([
      'machine 4 (kind 2): never clear of chrome (no tile held its whole outline on the canvas)',
    ]);
  });
});

describe('outline offenders: the side that differs, keyed by machine and side', () => {
  /** One machine whose sides read these cores (null: not measured), with no fringe. */
  function withCores(nodeId: number, cores: Record<SideName, number | null>): MachineOutline {
    const side = (core: number | null) =>
      core === null ? { measured: false as const, reason: 'all 5 sample lines skipped: 5 x the line crosses a label' } : { measured: true as const, core, fringe: 0, effective: core, lines: 5, skipped: 0 };
    // Taken at the quantum where the size table's outline width equals the widest core, so these
    // cases grade only which side differs from the others.
    const widest = Math.max(...Object.values(cores).filter((c): c is number => c !== null));
    return { nodeId, kind: 7, quantum: widest / 3, sides: { top: side(cores.top), right: side(cores.right), bottom: side(cores.bottom), left: side(cores.left) } };
  }

  it('names the side that differs from the other three, not the machine', () => {
    const g = gradeOutlineSides([withCores(3, { top: 4, right: 3, bottom: 4, left: 4 })], AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['3:right']);
  });

  it('names the thinner pair when two sides read one width and two another', () => {
    const g = gradeOutlineSides([withCores(6, { top: 8, right: 7, bottom: 8, left: 7 })], AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['6:right', '6:left']);
  });

  it('keys a side that was not measured as unmeasured', () => {
    const g = gradeOutlineSides([withCores(4, { top: 3, right: null, bottom: 3, left: 3 })], AA_OFF_AT_1, false);
    expect(g.offenders).toEqual([expect.objectContaining({ key: '4:right', unmeasured: true })]);
  });
});

describe('runGradeCell', () => {
  const CELL_BOOT: CaptureCell = { dpr: 1, aa: 'off', zoom: 'boot' };
  const ROW: DeclaredDefect = {
    property: 'outline-sides',
    dpr: 1,
    aa: 'off',
    zoom: 'boot',
    fixes: 'STRK-01',
    offenders: ['3:right'],
    kinds: ['width'],
    why: 'machine 3 right reads core 3 against 4 on its other sides',
  };
  const side = (core: number | null) =>
    core === null ? { measured: false as const, reason: 'all 5 sample lines skipped: 5 x the line crosses a label' } : { measured: true as const, core, fringe: 0, effective: core, lines: 5, skipped: 0 };
  const machine = (nodeId: number, top: number | null, right: number | null, bottom: number | null, left: number | null): MachineOutline => ({
    nodeId,
    kind: 7,
    // The boot quantum at ratio 1, where the size table's outline width is 4.
    quantum: 1.3027,
    sides: { top: side(top), right: side(right), bottom: side(bottom), left: side(left) },
  });
  const EVEN3 = machine(3, 4, 4, 4, 4);
  const THIN3 = machine(3, 4, 3, 4, 4);
  const EVEN5 = machine(5, 4, 4, 4, 4);
  const THIN5 = machine(5, 4, 4, 4, 3);

  /** A grade function over fixed outlines, the shape board-grade.capture.ts hands in. */
  const gradeOf = (outlines: MachineOutline[], neverClear: { nodeId: number; kind: number }[] = []) => (cell: CaptureCell) =>
    gradeOutlineSides(outlines, cell, false, neverClear);

  /** Run one cell and answer whether it threw (and with what) and whether the mark was reached. */
  function run(row: DeclaredDefect | undefined, grade: (cell: CaptureCell) => ReturnType<typeof gradeOutlineSides>) {
    let marked = false;
    let error: Error | null = null;
    try {
      runGradeCell(CELL_BOOT, row, grade, () => {
        marked = true;
      });
    } catch (e) {
      error = e as Error;
    }
    return { marked, error };
  }

  it('declared cell, the manifest entry is missing: throws and never reaches the expected-failure mark', () => {
    const r = run(ROW, () => {
      throw new Error('the manifest for boot dpr1-aa-off has no capture at zoom boot, which this cell expects');
    });
    expect(r.error?.message).toContain('has no capture at zoom boot');
    expect(r.marked).toBe(false);
  });

  it('declared cell, the declared offender reads not measured: throws and never reaches the mark', () => {
    const r = run(ROW, gradeOf([machine(3, 4, null, 4, 4), EVEN5]));
    expect(r.error?.message).toMatch(/3:right.*not measured/);
    expect(r.marked).toBe(false);
  });

  it('declared cell, a machine never clear of chrome: throws and never reaches the mark', () => {
    const r = run(ROW, gradeOf([THIN3, EVEN5], [{ nodeId: 7, kind: 2 }]));
    expect(r.error?.message).toContain('7:never-clear');
    expect(r.marked).toBe(false);
  });

  it('declared cell, the declared offender now passes and another machine fails: throws and never reaches the mark', () => {
    const r = run(ROW, gradeOf([EVEN3, THIN5]));
    expect(r.error?.message).toContain('3:right');
    expect(r.error?.message).toContain('5:left');
    expect(r.marked).toBe(false);
  });

  it('declared cell, the declared offenders plus one extra: throws and never reaches the mark', () => {
    const r = run(ROW, gradeOf([THIN3, THIN5]));
    expect(r.error?.message).toContain('5:left');
    expect(r.marked).toBe(false);
  });

  it('declared cell, exactly the declared offenders: reaches the mark, then throws the grade', () => {
    const r = run(ROW, gradeOf([THIN3, EVEN5]));
    expect(r.marked).toBe(true);
    expect(r.error?.message).toContain('machine 3 (kind 7) right');
  });

  it('declared cell, no offenders (the defect was fixed): reaches the mark and does not throw, so test.fail() reports it', () => {
    const r = run(ROW, gradeOf([EVEN3, EVEN5]));
    expect(r.marked).toBe(true);
    expect(r.error).toBeNull();
  });

  it('cell without a row, one offender: throws and never reaches the mark', () => {
    const r = run(undefined, gradeOf([THIN3, EVEN5]));
    expect(r.error?.message).toContain('machine 3 (kind 7) right');
    expect(r.marked).toBe(false);
  });

  it('cell without a row, no offenders: no throw, never reaches the mark', () => {
    const r = run(undefined, gradeOf([EVEN3, EVEN5]));
    expect(r.error).toBeNull();
    expect(r.marked).toBe(false);
  });

  it('checkDeclared lists each unmeasured offender, each declared key missing and each key not declared', () => {
    const g = gradeOutlineSides([machine(3, 4, 4, 4, 4), machine(5, 4, null, 4, 3)], CELL_BOOT, false);
    const reasons = checkDeclared(ROW, g);
    expect(reasons).toHaveLength(3);
    expect(reasons.filter((r) => r.startsWith('5:right was not measured'))).toHaveLength(1);
    expect(reasons.filter((r) => r.startsWith("5:right fails but the row doesn't declare it"))).toHaveLength(1);
    expect(reasons.some((r) => r.includes('3:right') && r.includes('declared'))).toBe(true);
    expect(checkDeclared(ROW, gradeOutlineSides([THIN3], CELL_BOOT, false))).toEqual([]);
  });

  it('declared for a grey fringe, the same side comes off the table width instead: throws and never reaches the mark', () => {
    // The 1.18 outline rows are declared for a 1 px fringe on sides at the table width. A side
    // whose core regresses names the same key, and the row's kinds are what tell the two apart.
    const fringeRow: DeclaredDefect = { ...ROW, kinds: ['fringe'], why: 'machine 3 right carries a 1 px grey fringe' };
    const fringed = machine(3, 4, 4, 4, 4);
    fringed.sides.right = { measured: true, core: 4, fringe: 1, effective: 4.5, lines: 5, skipped: 0 };
    const atFringe = run(fringeRow, gradeOf([fringed, EVEN5]));
    expect(atFringe.marked).toBe(true);
    const atWidth = run(fringeRow, gradeOf([THIN3, EVEN5]));
    expect(atWidth.error?.message).toMatch(/3:right fails as width, and the row declares only fringe/);
    expect(atWidth.marked).toBe(false);
  });
});

describe('the declared rows', () => {
  const ROW: DeclaredDefect = {
    property: 'outline-sides',
    dpr: 1,
    aa: 'off',
    zoom: 'boot',
    fixes: 'STRK-01',
    offenders: ['3:right'],
    kinds: ['width'],
    why: 'machine 3 right reads core 3 against 4',
  };

  it('stops collection on a row that matches no grading cell, such as a zoom no requirement grades', () => {
    expect(() => assertDeclaredRowsMatchCells([{ ...ROW, zoom: 0.5 }])).toThrow(/matches no grading cell/);
    expect(() => assertDeclaredRowsMatchCells([{ ...ROW, dpr: 1.5 }])).toThrow(/matches no grading cell/);
    expect(() => assertDeclaredRowsMatchCells([ROW])).not.toThrow();
  });

  it('stops collection on two rows that declare one cell', () => {
    expect(() => assertDeclaredRowsMatchCells([ROW, { ...ROW, offenders: ['5:left'] }])).toThrow(/2 rows declare/);
  });

  it('holds rows the collection check accepts, each with its property\'s offender keys and tag, no repeats and numbers in its reason', () => {
    expect(() => assertDeclaredRowsMatchCells()).not.toThrow();
    expect(DECLARED_DEFECTS.length).toBeGreaterThan(0);
    for (const property of PROPERTY_IDS) {
      expect(DECLARED_DEFECTS.filter((r) => r.property === property).length, property).toBeLessThanOrEqual(gradingCells(property).length);
    }
    const keyShape: Record<PropertyId, RegExp> = {
      'outline-sides': /^\d+:(top|right|bottom|left)$/,
      'glyph-strokes': /^\d+:leg-\d+$/,
      'fault-ring': /^\d+:fault-\d+$/,
      'belt-dash': /^\d+:tile-\d+$/,
      'rail-vs-outline': /^\d+:rail$/,
      'cap-in-cell': /^\d+:collar-\d+$/,
      'belt-band': /^\d+:band-\d+$/,
      'dot-in-cell': /^dot-\d+$/,
      'overlay-rings': /^((hover|selection):\d+:(top|right|bottom|left)|rotate:\d+)$/,
      'alert-ring': /^\d+:alert-(top|right|bottom|left)$/,
    };
    const tagOf: Record<PropertyId, DeclaredDefect['fixes']> = {
      'outline-sides': 'STRK-01',
      'glyph-strokes': 'STRK-01',
      'fault-ring': 'STRK-02',
      'belt-dash': 'STRK-02',
      'rail-vs-outline': 'STRK-03',
      'cap-in-cell': 'STRK-03',
      'belt-band': 'STRK-04',
      'dot-in-cell': 'STRK-03',
      'overlay-rings': 'STRK-02',
      'alert-ring': 'STRK-02',
    };
    for (const row of DECLARED_DEFECTS) {
      expect(row.offenders.length, row.why).toBeGreaterThan(0);
      expect(new Set(row.offenders).size, row.why).toBe(row.offenders.length);
      for (const k of row.offenders) expect(k, row.why).toMatch(keyShape[row.property]);
      expect(row.offenders, row.why).not.toContain('no-subjects');
      expect(row.fixes, row.why).toBe(tagOf[row.property]);
      expect(row.why).toMatch(/\d/);
    }
  });
});

// ---------------------------------------------------------------------------
// Glyph legs, fault rings, belt dash, rail against outline and cap against cell (plan 107-07)
// ---------------------------------------------------------------------------

const GLYPH_INK = LOCKED_SKIN.palette.ramp[4];
const NUB_INK = LOCKED_SKIN.palette.ramp[3];
const TREAD_INK = LOCKED_SKIN.palette.ramp[4];
const BOOT_OFF: CaptureCell = { dpr: 1, aa: 'off', zoom: 'boot' };
const BOOT_AA_ON: CaptureCell = { dpr: 1, aa: 'shipped', zoom: 'boot' };
const AT_HALF: CaptureCell = { dpr: 1, aa: 'off', zoom: 0.5 };
const AT_QUARTER: CaptureCell = { dpr: 1, aa: 'off', zoom: 0.25 };

/** The colour `t` of the way from the floor to `ink`. */
function blend(ink: number, t: number): number {
  const [fr, fg, fb] = rgb(FLOOR);
  const [ir, ig, ib] = rgb(ink);
  const mix = (f: number, i: number) => Math.round(f + (i - f) * t);
  return (mix(fr, ir) << 16) | (mix(fg, ig) << 8) | mix(fb, ib);
}

// --- the Factory glyph -------------------------------------------------------------------------

/** A 3x3 Factory on cells (0,0) to (2,2), its glyph box the whole 96 px footprint. Scale 1.5: a 2u leg is 3 px. */
const GLYPH_SCALE = 1.5;
const GLYPH_NODE: CaptureNode = {
  id: 1,
  kind: 2,
  state: state_tag.IDLE,
  cells: [0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => [x, y] as [number, number])),
  ports: [],
  isLabel: false,
  glyph: { subject: 'factory', box: { x: 0, y: 0, w: 96, h: 96, footW: 96, footH: 96 } },
};
const GLYPH_SIZE = 160;

function glyphFacts(over: Partial<CaptureFacts> = {}): CaptureFacts {
  return facts({
    backing: { width: GLYPH_SIZE, height: GLYPH_SIZE },
    client: { width: GLYPH_SIZE, height: GLYPH_SIZE },
    clientRect: { left: 0, top: 0, width: GLYPH_SIZE, height: GLYPH_SIZE },
    camera: { x: 0, y: 0, scale: GLYPH_SCALE },
    nodes: [GLYPH_NODE],
    ...over,
  });
}

/** Paint one leg `profile` across (pixel values from its low edge), as long as the segment plus the stroke. */
function paintLeg(img: DecodedImage, seg: GlyphSegment, profile: number[]): void {
  const k = GLYPH_SCALE;
  const start = Math.round(seg.at * k - profile.length / 2);
  const lo = Math.floor(Math.min(seg.from, seg.to) * k - profile.length / 2);
  const hi = Math.ceil(Math.max(seg.from, seg.to) * k + profile.length / 2) - 1;
  for (let along = lo; along <= hi; along++) {
    profile.forEach((c, i) => (seg.orient === 'V' ? paint(img, start + i, along, c) : paint(img, along, start + i, c)));
  }
}

/** The whole glyph, every leg `profile` unless `override` swaps one leg's. */
function glyph(img: DecodedImage, profile: number[], override: Record<number, number[]> = {}): void {
  for (const seg of factoryGlyph().segments) paintLeg(img, seg, override[seg.leg] ?? profile);
}

const LEG3 = [GLYPH_INK, GLYPH_INK, GLYPH_INK];

describe('glyph strokes: the Factory glyph legs', () => {
  it('reads the legs from factory.svg itself: 14 H and V segments of the two braces', () => {
    const { segments } = factoryGlyph();
    expect(segments).toHaveLength(14);
    expect(segments[0]).toMatchObject({ leg: 0, part: 'brace-left', orient: 'H', at: 26, from: 44, to: 32 });
    expect(segments[1]).toMatchObject({ leg: 1, part: 'brace-left', orient: 'V', at: 32, from: 26, to: 44 });
  });

  it('reads every leg at 3 px as a core of 3, and the grade passes', () => {
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3);
    const rows = measureGlyphStrokes(img, glyphFacts(), GLYPH_NODE);
    expect(rows).toHaveLength(14);
    for (const r of rows) expect(r.width, r.segment).toMatchObject({ measured: true, core: 3, fringe: 0 });
    expect(gradeGlyphStrokes(rows, BOOT_OFF, false).offenders).toEqual([]);
  });

  it('fails one leg at 2 px beside legs at 3 px, naming the leg', () => {
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3, { 1: [GLYPH_INK, GLYPH_INK] });
    const g = gradeGlyphStrokes(measureGlyphStrokes(img, glyphFacts(), GLYPH_NODE), BOOT_OFF, false);
    expect(g.offenders).toEqual([expect.objectContaining({ key: '1:leg-1', unmeasured: false })]);
  });

  it('with antialiasing on, passes equal effective widths away from the zooms people work at, and fails the fringe at boot zoom', () => {
    const img = blank(GLYPH_SIZE);
    const half = blend(GLYPH_INK, 0.5);
    glyph(img, [half, GLYPH_INK, GLYPH_INK, half]);
    const rows = measureGlyphStrokes(img, glyphFacts(), GLYPH_NODE);
    for (const r of rows) expect(r.width, r.segment).toMatchObject({ measured: true, core: 2, fringe: 2 });
    expect(gradeGlyphStrokes(rows, AA_ON_AT_2, true).offenders).toEqual([]);
    const atBoot = gradeGlyphStrokes(rows, BOOT_AA_ON, true);
    expect(atBoot.offenders).toHaveLength(14);
    expect(atBoot.explain).toMatch(/fringe/);
  });

  it('fails effective widths spread by more than the tolerance with antialiasing on', () => {
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3, { 4: [GLYPH_INK, GLYPH_INK, blend(GLYPH_INK, 0.5)] });
    const g = gradeGlyphStrokes(measureGlyphStrokes(img, glyphFacts(), GLYPH_NODE), AA_ON_AT_2, true);
    expect(g.offenders.map((o) => o.key)).toEqual(['1:leg-4']);
  });

  it('reads a glyph under a chrome panel as not measured on every leg, and the grade lists each one', () => {
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3);
    const f = glyphFacts({ panels: [{ left: 0, top: 0, width: GLYPH_SIZE, height: GLYPH_SIZE }] });
    const rows = measureGlyphStrokes(img, f, GLYPH_NODE);
    for (const r of rows) expect(r.width.measured).toBe(false);
    const g = gradeGlyphStrokes(rows, BOOT_OFF, false);
    expect(g.offenders).toHaveLength(14);
    expect(g.offenders.every((o) => o.unmeasured)).toBe(true);
  });

  it('holds every leg to the size table width: four equal legs at core 2 fail at quantum 1.3027 and pass at core 3', () => {
    const legRow = (n: number, core: number, effective = core): GlyphLegRow => ({
      nodeId: 1,
      leg: `leg-${n}`,
      segment: 'H',
      width: { measured: true as const, core, fringe: 0, effective, lines: 3, skipped: 0 },
      quantum: 1.3027,
      fitScale: 1,
      strokeWidth: 2,
    });
    const cell: CaptureCell = { dpr: 1, aa: 'off', zoom: 2 };
    const thin = [0, 1, 2, 3].map((n) => legRow(n, 2));
    const g = gradeGlyphStrokes(thin, cell, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['1:leg-0', '1:leg-1', '1:leg-2', '1:leg-3']);
    expect(g.explain).toMatch(/table width 3/);
    expect(gradeGlyphStrokes([0, 1, 2, 3].map((n) => legRow(n, 3)), cell, false).offenders).toEqual([]);
    // With antialiasing on, the effective width is held within 0.25 px of the same width.
    expect(gradeGlyphStrokes([0, 1, 2, 3].map((n) => legRow(n, 2, 2.5)), cell, true).offenders).toHaveLength(4);
    expect(gradeGlyphStrokes([0, 1, 2, 3].map((n) => legRow(n, 2, 2.9)), cell, true).offenders).toEqual([]);
  });

  it('reads the band where the renderer draws it: the snapped centreline at a fractional quantum', () => {
    // Scale 1.3027: every leg 3 device px wide, its edges on whole device pixels.
    const k = 1.3027;
    const img = blank(GLYPH_SIZE);
    for (const seg of factoryGlyph().segments) {
      const c = (Math.round(seg.at * k - 1.5) + 1.5) / k;
      const start = Math.round(c * k - 1.5);
      const lo = Math.floor(Math.min(seg.from, seg.to) * k - 1.5);
      const hi = Math.ceil(Math.max(seg.from, seg.to) * k + 1.5) - 1;
      for (let along = lo; along <= hi; along++) {
        for (let i = 0; i < 3; i++) (seg.orient === 'V' ? paint(img, start + i, along, GLYPH_INK) : paint(img, along, start + i, GLYPH_INK));
      }
    }
    const rows = measureGlyphStrokes(img, glyphFacts({ camera: { x: 0, y: 0, scale: k } }), GLYPH_NODE);
    for (const r of rows) {
      expect(r.width, r.segment).toMatchObject({ measured: true, core: 3, fringe: 0 });
      expect(r.fitScale).toBe(1);
      expect(r.quantum).toBe(k);
    }
    expect(gradeGlyphStrokes(rows, BOOT_OFF, false).offenders).toEqual([]);
  });

  it('refuses to map a glyph whose drawn footprint disagrees with the scene footprint, such as a rotated body', () => {
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3);
    const odd: CaptureNode = { ...GLYPH_NODE, glyph: { subject: 'factory', box: { x: 0, y: 0, w: 96, h: 96, footW: 96, footH: 64 } } };
    const rows = measureGlyphStrokes(img, glyphFacts({ nodes: [odd] }), odd);
    expect(rows.every((r) => !r.width.measured)).toBe(true);
  });
});

// --- the fault ring ----------------------------------------------------------------------------

/**
 * A 1x1 machine on cell (0,0) with a fault port on its south side. Camera scale 2 and a pan put the
 * nub anchor (16, 32.5) at device (64, 40): core radius 4, ring from 8.75 to 11.25 px.
 */
const RING_NODE: CaptureNode = {
  id: 4,
  kind: 7,
  state: state_tag.IDLE,
  cells: [[0, 0]],
  ports: [{ index: 2, cell_x: 0, cell_y: 0, side: 2, role: 2 }],
  isLabel: false,
  glyph: null,
};
const RING_CENTRE = { x: 64, y: 40 };

function ringFacts(over: Partial<CaptureFacts> = {}): CaptureFacts {
  return facts({ camera: { x: 32, y: -25, scale: 2 }, nodes: [RING_NODE], ...over });
}

/** Paint the fault nub: a core disc and a ring, `ringInk(angle)` choosing each ring pixel's colour (null: leave the floor). */
function ring(img: DecodedImage, opts: { holeFilled?: boolean; ringInk?: (deg: number) => number | null } = {}): void {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const dx = x + 0.5 - RING_CENTRE.x;
      const dy = y + 0.5 - RING_CENTRE.y;
      const d = Math.hypot(dx, dy);
      // Degrees from the outward normal (south, +y), either way round.
      const deg = Math.abs((Math.atan2(dx, dy) * 180) / Math.PI);
      if (d <= 4 || (opts.holeFilled === true && d <= 11.25)) paint(img, x, y, NUB_INK);
      else if (d >= 8.75 && d <= 11.25) {
        const c = opts.ringInk ? opts.ringInk(deg) : NUB_INK;
        if (c !== null) paint(img, x, y, c);
      }
    }
  }
}

const PORT = RING_NODE.ports[0];
/** The rays at 45 degrees to the axes among those a south-side ring reads (the two pointing outward). */
const HALF_RING_DIAGONAL_RAYS = 2;

describe('fault ring: continuous, keeps its hole, at least one device pixel wide', () => {
  it('reads the ring the renderer draws at 0.5: 1.5 px, no gap, a core of 1, the hole closed only on the diagonal rays', () => {
    // Scale 0.5: the anchor (16, 32.5) snaps to (16, 32), device (64, 40) after the pan, a pixel
    // corner. Core radius 1 px, the ring 1.75 to 3.25 px. On a ray at 45 degrees from a pixel
    // corner the pixel after the core's is already inside the ring, so no floor pixel sits between
    // them: the hole the eye sees can't show on those rays. The nub's radii decide that, not the
    // stroke width; the grade names it.
    const img = blank();
    for (let y = 30; y < 50; y++) {
      for (let x = 54; x < 74; x++) {
        const d = Math.hypot(x + 0.5 - 64, y + 0.5 - 40);
        if (d <= 1 || (d >= 1.75 && d <= 3.25)) paint(img, x, y, NUB_INK);
      }
    }
    const row = measureFaultRing(img, ringFacts({ camera: { x: 56, y: 24, scale: 0.5 } }), RING_NODE, PORT);
    expect(row.ring).toMatchObject({ measured: true, gaps: 0 });
    if (!row.ring.measured) throw new Error('not measured');
    expect(row.ring.minCore).toBeGreaterThanOrEqual(1);
    expect(row.ring.holeClosed).toBe(HALF_RING_DIAGONAL_RAYS);
    const g = gradeFaultRing([row], AT_HALF, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['4:fault-2']);
    expect(g.explain).toMatch(/hole/);
    expect(g.explain).not.toMatch(/gap|core/);
  });

  it('reads a clean ring as no gap, an open hole and a core of at least 1 on every ray, and the grade passes', () => {
    const img = blank();
    ring(img);
    const row = measureFaultRing(img, ringFacts(), RING_NODE, PORT);
    expect(row.ring).toMatchObject({ measured: true, gaps: 0, holeClosed: 0 });
    if (!row.ring.measured) throw new Error('not measured');
    expect(row.ring.rays).toBeGreaterThanOrEqual(16);
    expect(row.ring.minCore).toBeGreaterThanOrEqual(1);
    expect(gradeFaultRing([row], AT_HALF, false).offenders).toEqual([]);
  });

  it('fails a ring with a 30 degree arc missing, on its gaps', () => {
    const img = blank();
    ring(img, { ringInk: (deg) => (deg <= 15 ? null : NUB_INK) });
    const row = measureFaultRing(img, ringFacts(), RING_NODE, PORT);
    expect(row.ring).toMatchObject({ measured: true });
    if (!row.ring.measured) throw new Error('not measured');
    expect(row.ring.gaps).toBeGreaterThanOrEqual(2);
    const g = gradeFaultRing([row], AT_HALF, false);
    expect(g.offenders).toEqual([expect.objectContaining({ key: '4:fault-2', unmeasured: false })]);
    expect(g.explain).toMatch(/gap/);
  });

  it('fails a ring whose hole is filled with ink, on the hole', () => {
    const img = blank();
    ring(img, { holeFilled: true });
    const row = measureFaultRing(img, ringFacts(), RING_NODE, PORT);
    expect(row.ring).toMatchObject({ measured: true, gaps: 0 });
    if (!row.ring.measured) throw new Error('not measured');
    expect(row.ring.holeClosed).toBe(row.ring.rays);
    const g = gradeFaultRing([row], AT_HALF, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['4:fault-2']);
    expect(g.explain).toMatch(/hole/);
  });

  it('fails a ring whose radial core is 0 at some angle with antialiasing off, on the one-pixel floor', () => {
    const img = blank();
    ring(img, { ringInk: (deg) => (deg >= 20 && deg <= 50 ? blend(NUB_INK, 0.5) : NUB_INK) });
    const row = measureFaultRing(img, ringFacts(), RING_NODE, PORT);
    expect(row.ring).toMatchObject({ measured: true, gaps: 0, holeClosed: 0, minCore: 0 });
    const g = gradeFaultRing([row], AT_HALF, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['4:fault-2']);
    expect(g.explain).toMatch(/core/);
  });

  it('reads a ring under a chrome panel as not measured, and the grade counts it as an unmeasured offender', () => {
    const img = blank();
    ring(img);
    const row = measureFaultRing(img, ringFacts({ panels: [{ left: 40, top: 20, width: 50, height: 50 }] }), RING_NODE, PORT);
    expect(row.ring.measured).toBe(false);
    expect(gradeFaultRing([row], AT_HALF, false).offenders).toEqual([expect.objectContaining({ key: '4:fault-2', unmeasured: true })]);
  });
});

// --- the belt dash, the rail and the cap -------------------------------------------------------

const straight = (cell_x: number, cell_y: number, axis = 0): CaptureBelt['tiles'][number] => ({ cell_x, cell_y, kind: { Straight: { axis } } });

/** A three-tile horizontal belt on cells (1,1) to (3,1). */
const DASH_BELT: CaptureBelt = { id: 7, tiles: [straight(1, 1), straight(2, 1), straight(3, 1)], docks: [], collars: [] };

/** At scale 1: rails on rows 38 and 57, the 2 px dash on rows 47 and 48, 10 on and 6 off from x 32. */
function dashBelt(img: DecodedImage, opts: { holeAt?: number } = {}): void {
  for (let x = 32; x < 128; x++) {
    paint(img, x, 38, TREAD_INK);
    paint(img, x, 57, TREAD_INK);
    if ((x - 32) % 16 < 10 && x !== opts.holeAt) {
      paint(img, x, 47, TREAD_INK);
      paint(img, x, 48, TREAD_INK);
    }
  }
}

/** At scale 0.5 the tile centres sit at device x 24, 40, 56 on row 24: rails on rows 19 and 28, an 8 px tick on row 24. */
function tickBelt(img: DecodedImage, opts: { missing?: number } = {}): void {
  for (let x = 16; x < 64; x++) {
    paint(img, x, 19, TREAD_INK);
    paint(img, x, 28, TREAD_INK);
  }
  [24, 40, 56].forEach((c, i) => {
    if (i !== opts.missing) for (let x = c - 4; x < c + 4; x++) paint(img, x, 24, TREAD_INK);
  });
}

const HALF_FACTS = (over: Partial<CaptureFacts> = {}) => facts({ camera: { x: 0, y: 0, scale: 0.5 }, nodes: [], belts: [DASH_BELT], ...over });

describe('belt dash: no gap in a straight tile dash or its low-zoom tick', () => {
  it('reads a run of 10-on, 6-off dashes as no gap in any tile, and the grade passes', () => {
    const img = blank();
    dashBelt(img);
    const rows = measureBeltDash(img, facts({ nodes: [], belts: [DASH_BELT] }), DASH_BELT);
    expect(rows.map((r) => r.tile)).toEqual([0, 1, 2]);
    for (const r of rows) expect(r.stroke, `tile ${r.tile}`).toMatchObject({ measured: true, gaps: 0 });
    expect(rows[0].mode).toBe('dash');
    expect(gradeBeltDash(rows, AA_OFF_AT_1, false).offenders).toEqual([]);
  });

  it('fails the same run with a one-pixel hole inside one dash, naming the tile', () => {
    const img = blank();
    dashBelt(img, { holeAt: 52 });
    const rows = measureBeltDash(img, facts({ nodes: [], belts: [DASH_BELT] }), DASH_BELT);
    expect(rows[0].stroke).toMatchObject({ measured: true, gaps: 1, longestGapPx: 1 });
    expect(gradeBeltDash(rows, AA_OFF_AT_1, false).offenders).toEqual([expect.objectContaining({ key: '7:tile-0', unmeasured: false })]);
  });

  it('below the switch zoom, passes a present 1 px tick and fails a tile whose tick is missing', () => {
    const clean = blank();
    tickBelt(clean);
    const rows = measureBeltDash(clean, HALF_FACTS(), DASH_BELT);
    expect(rows[0].mode).toBe('tick');
    for (const r of rows) expect(r.stroke, `tile ${r.tile}`).toMatchObject({ measured: true, gaps: 0, core: 1 });
    expect(gradeBeltDash(rows, AT_HALF, false).offenders).toEqual([]);

    const img = blank();
    tickBelt(img, { missing: 1 });
    const g = gradeBeltDash(measureBeltDash(img, HALF_FACTS(), DASH_BELT), AT_HALF, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['7:tile-1']);
  });

  it('at the minimum-zoom clamp, passes the one-row floored tick on either side of the centre and fails a missing tick', () => {
    // At scale 0.25 the tile centres sit at device x 12, 20, 28 on row 12. The floored tread is
    // one device row on the band's far side of the centre: row 12 for a tile drawn unrotated, row
    // 11 for one turned half a turn (the middle tile here). A tick is 4 px, x c-2 to c+1. Rails:
    // north on row 9, south on row 14.
    const quarter = facts({ camera: { x: 0, y: 0, scale: 0.25 }, nodes: [], belts: [DASH_BELT] });
    const paintTick = (img: DecodedImage, missing?: number): void => {
      for (let x = 8; x < 32; x++) {
        paint(img, x, 9, TREAD_INK);
        paint(img, x, 14, TREAD_INK);
      }
      [12, 20, 28].forEach((c, i) => {
        if (i !== missing) for (let x = c - 2; x < c + 2; x++) paint(img, x, i === 1 ? 11 : 12, TREAD_INK);
      });
    };
    const clean = blank();
    paintTick(clean);
    const rows = measureBeltDash(clean, quarter, DASH_BELT);
    expect(rows[0].mode).toBe('tick');
    for (const r of rows) expect(r.stroke, `tile ${r.tile}`).toMatchObject({ measured: true, gaps: 0, core: 1 });
    expect(gradeBeltDash(rows, AT_QUARTER, false).offenders).toEqual([]);

    const img = blank();
    paintTick(img, 2);
    const g = gradeBeltDash(measureBeltDash(img, quarter, DASH_BELT), AT_QUARTER, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['7:tile-2']);
  });

  it('reads a tile fully under a cable as not measured, and the grade counts it as unmeasured', () => {
    const img = blank();
    dashBelt(img);
    const f = facts({ nodes: [], belts: [DASH_BELT], cables: [[{ x: 30, y: 48 }, { x: 130, y: 48 }]] });
    const rows = measureBeltDash(img, f, DASH_BELT);
    for (const r of rows) expect(r.stroke.measured).toBe(false);
    expect(gradeBeltDash(rows, AA_OFF_AT_1, false).offenders.every((o) => o.unmeasured)).toBe(true);
  });
});

// --- the belt band -----------------------------------------------------------------------------

const BAND_INK = LOCKED_SKIN.palette.ramp[1];

/**
 * DASH_BELT at scale 1 with its lane filled: the band between the rails on rows 39 to 56 from x 32
 * to 127, then the rails and dash on top. `lane` swaps the fill colour; `seamAt` paints one column
 * of the lane in the board colour.
 */
function bandBelt(img: DecodedImage, opts: { lane?: number; seamAt?: number } = {}): void {
  fillRect(img, 32, 39, 127, 56, opts.lane ?? BAND_INK);
  if (opts.seamAt !== undefined) fillRect(img, opts.seamAt, 39, opts.seamAt, 56, FLOOR);
  dashBelt(img);
}

describe('belt band: the lane between the rails reads one step off the board', () => {
  const bandFacts = (over: Partial<CaptureFacts> = {}) => facts({ nodes: [], belts: [DASH_BELT], ...over });

  it('reads a lane filled with the band colour as every pixel on the band, and the grade passes', () => {
    const img = blank();
    bandBelt(img);
    const rows = measureBeltBand(img, bandFacts(), DASH_BELT);
    expect(rows.map((r) => r.tile)).toEqual([0, 1, 2]);
    // Each tile reads 32 columns of rows 39 to 46 and 49 to 56: the rails' inner edges to the dash.
    for (const r of rows) expect(r.band, `tile ${r.tile}`).toMatchObject({ measured: true, readPx: 32 * 16, offPx: 0, seamCols: 0 });
    expect(gradeBeltBand(rows, AA_OFF_AT_1).offenders).toEqual([]);
  });

  it('fails a lane left at the board colour, naming each tile with the colour it read', () => {
    const img = blank();
    dashBelt(img);
    const g = gradeBeltBand(measureBeltBand(img, bandFacts(), DASH_BELT), AA_OFF_AT_1);
    expect(g.offenders.map((o) => o.key)).toEqual(['7:band-0', '7:band-1', '7:band-2']);
    for (const o of g.offenders) {
      expect(o.unmeasured).toBe(false);
      expect(o.text).toContain('0x1b1f27');
      expect(o.text).toMatch(/512 of 512/);
    }
  });

  it('says why a tile fails: board showing through is colour and seam, never a blend', () => {
    const img = blank();
    dashBelt(img);
    const g = gradeBeltBand(measureBeltBand(img, bandFacts(), DASH_BELT), AA_OFF_AT_1);
    for (const o of g.offenders) expect(o.kinds, o.key).toEqual(['seam', 'colour']);
  });

  it('tells a band-to-rail blend on the lane row beside a rail from pure rail ink there', () => {
    // Row 39 is the lane row beside the top rail. 0x373d48 is one of the blends the page's
    // compositing leaves there at ratio 1.18 (about a tenth of the way from the band to the rail ink).
    const blended = blank();
    bandBelt(blended);
    for (let x = 70; x < 80; x++) paint(blended, x, 39, 0x373d48);
    const b = gradeBeltBand(measureBeltBand(blended, bandFacts(), DASH_BELT), AA_OFF_AT_1);
    expect(b.offenders.map((o) => [o.key, o.kinds])).toEqual([['7:band-1', ['blend']]]);
    expect(b.offenders[0].text).toMatch(/10 of 512 lane px blended/);

    const inked = blank();
    bandBelt(inked);
    for (let x = 70; x < 80; x++) paint(inked, x, 39, TREAD_INK);
    const r = gradeBeltBand(measureBeltBand(inked, bandFacts(), DASH_BELT), AA_OFF_AT_1);
    expect(r.offenders.map((o) => [o.key, o.kinds])).toEqual([['7:band-1', ['colour']]]);
  });

  it('isBandRailBlend: past the band and short of half way to the rail ink, on the line between them', () => {
    for (const c of [0x373d48, 0x3a3f4b, 0x343945, 0x393e4a, 0x3d434f]) expect(isBandRailBlend(rgb(c)), c.toString(16)).toBe(true);
    for (const c of [BAND_INK, FLOOR, TREAD_INK, 0x7a8291, 0xffb454, 0x2a2f60]) expect(isBandRailBlend(rgb(c)), c.toString(16)).toBe(false);
  });

  it('fails a run with one board-coloured column between two tiles, on that column, and passes its clean twin', () => {
    const img = blank();
    bandBelt(img, { seamAt: 64 });
    const rows = measureBeltBand(img, bandFacts(), DASH_BELT);
    expect(rows[1].band).toMatchObject({ measured: true, seamCols: 1, offPx: 16 });
    const g = gradeBeltBand(rows, AA_OFF_AT_1);
    expect(g.offenders.map((o) => o.key)).toEqual(['7:band-1']);
    expect(g.offenders[0].text).toMatch(/1 board-coloured column/);
  });

  it('skips a lane pixel under an item dot, and fails the same pixel with no dot over it', () => {
    const img = blank();
    bandBelt(img);
    paint(img, 80, 42, 0xffb454);
    expect(gradeBeltBand(measureBeltBand(img, bandFacts({ itemDots: [{ x: 80, y: 42 }] }), DASH_BELT), AA_OFF_AT_1).offenders).toEqual([]);
    const g = gradeBeltBand(measureBeltBand(img, bandFacts(), DASH_BELT), AA_OFF_AT_1);
    expect(g.offenders.map((o) => o.key)).toEqual(['7:band-1']);
    expect(g.offenders[0].text).toContain('0xffb454');
  });

  it('reads a tile fully under a mask as not measured, and the grade counts it as unmeasured', () => {
    const img = blank();
    bandBelt(img);
    const rows = measureBeltBand(img, bandFacts({ panels: [{ left: 0, top: 30, width: SIZE, height: 40 }] }), DASH_BELT);
    for (const r of rows) expect(r.band.measured, `tile ${r.tile}`).toBe(false);
    const g = gradeBeltBand(rows, AA_OFF_AT_1);
    expect(g.offenders).toHaveLength(3);
    expect(g.offenders.every((o) => o.unmeasured)).toBe(true);
  });

  it('masks the status strip that hangs over the board, and fails the same lane with no strip listed', () => {
    const img = blank();
    bandBelt(img);
    fillRect(img, 70, 36, 100, 44, LOCKED_SKIN.palette.ramp[2]);
    const strip = { left: 68, top: 30, width: 36, height: 16 };
    expect(gradeBeltBand(measureBeltBand(img, bandFacts({ overlays: [strip] }), DASH_BELT), AA_OFF_AT_1).offenders).toEqual([]);
    expect(gradeBeltBand(measureBeltBand(img, bandFacts(), DASH_BELT), AA_OFF_AT_1).offenders.map((o) => o.key)).toEqual(['7:band-1', '7:band-2']);
  });

  it("masks a fault-exit cap out to its ring's outer edge, half the ring's stroke past the cap radius", () => {
    // Scale 2, a machine on cell (0,1) with a fault exit on its east side and a two-tile belt
    // whose Tail plugs into it. The cap is a ring of radius 12 device px stroked 4 wide, so it
    // reaches 14 px from its centre at device (65, 96), across the lane strip at rows 82 to 84.
    const node: CaptureNode = { ...NODE, id: 3, cells: [[0, 1]], ports: [{ index: 0, cell_x: 0, cell_y: 1, side: 1, role: 2 }] };
    const belt: CaptureBelt = { id: 9, tiles: [straight(1, 1), straight(2, 1)], docks: [{ end: 'Tail', node: 3, port: FAULT_PORT }], collars: [] };
    const size = 200;
    const img = blank(size);
    fillRect(img, 64, 78, 191, 113, BAND_INK);
    for (let y = 0; y < size; y++) {
      for (let x = 64; x < size; x++) {
        const r = Math.hypot(x + 0.5 - 65, y + 0.5 - 96);
        if ((r >= 10 && r <= 14) || r <= 4) paint(img, x, y, LOCKED_SKIN.palette.ramp[3]);
      }
    }
    const f = facts({
      backing: { width: size, height: size },
      client: { width: size, height: size },
      clientRect: { left: 0, top: 0, width: size, height: size },
      camera: { x: 0, y: 0, scale: 2 },
      nodes: [node],
      belts: [belt],
    });
    const rows = measureBeltBand(img, f, belt);
    expect(rows[0].band).toMatchObject({ measured: true, offPx: 0 });
    expect(gradeBeltBand(rows, AA_OFF_AT_1).offenders).toEqual([]);
  });

  it('below the switch zoom, reads the centre rows outside the tick too', () => {
    // Scale 0.5: rails on rows 19 and 28, the strips on rows 20 to 22 and 25 to 27, the tick on
    // row 24 over the 8 px at each tile centre; the centre rows 23 and 24 count outside the tick.
    const full = blank();
    fillRect(full, 16, 20, 63, 27, BAND_INK);
    tickBelt(full);
    const rows = measureBeltBand(full, HALF_FACTS(), DASH_BELT);
    for (const r of rows) expect(r.band, `tile ${r.tile}`).toMatchObject({ measured: true, offPx: 0 });
    expect(gradeBeltBand(rows, AT_HALF).offenders).toEqual([]);

    const strips = blank();
    fillRect(strips, 16, 20, 63, 22, BAND_INK);
    fillRect(strips, 16, 25, 63, 27, BAND_INK);
    tickBelt(strips);
    const g = gradeBeltBand(measureBeltBand(strips, HALF_FACTS(), DASH_BELT), AT_HALF);
    expect(g.offenders.map((o) => o.key)).toEqual(['7:band-0', '7:band-1', '7:band-2']);
  });

  it("at a fractional quantum, leaves a corner's centreline pixel in the shared end column to the corner, and reads it beside a straight", () => {
    // Scale 0.3, ratio 1: the half cell is 4.8 device px, so tile (2,1), centred on device column
    // 24, reads columns 19 to 28, one past its own pixels at each end. The centre rows are 13 and
    // 14, and the tick covers columns 20 to 27. Ink on the centre row in column 28 is the next
    // tile's: a corner draws its tread there, a straight doesn't.
    const at = { camera: { x: 0, y: 0, scale: 0.3 }, nodes: [] };
    const withEnd = (end: CaptureBelt['tiles'][number]): CaptureBelt => ({ id: 6, tiles: [straight(2, 1), end], docks: [], collars: [] });
    const corner: CaptureBelt['tiles'][number] = { cell_x: 3, cell_y: 1, kind: { Corner: { from: 3, to: 0 } } };
    const img = blank(64);
    fillRect(img, 0, 0, 63, 30, BAND_INK);
    paint(img, 28, 14, TREAD_INK);
    const beside = (end: CaptureBelt['tiles'][number]) => {
      const belt = withEnd(end);
      return measureBeltBand(img, facts({ ...at, belts: [belt] }), belt).find((r) => r.tile === 0)?.band;
    };
    expect(beside(corner)).toMatchObject({ measured: true, offPx: 0 });
    expect(beside(straight(3, 1))).toMatchObject({ measured: true, offPx: 1, offColours: '0xb0bacb x 1' });
  });
});

/** NODE's 3 px outline plus a two-tile belt on cells (1,3) and (2,3): rails on rows 102 and 121. */
const RAIL_BELT: CaptureBelt = { id: 8, tiles: [straight(1, 3), straight(2, 3)], docks: [], collars: [] };

function railBelt(img: DecodedImage, width: number): void {
  for (let x = 32; x < 96; x++) {
    for (let i = 0; i < width; i++) {
      paint(img, x, 102 + i, TREAD_INK);
      paint(img, x, 121 - i, TREAD_INK);
    }
  }
}

describe('rail against outline: a belt rail no wider than a machine outline', () => {
  const railFacts = (over: Partial<CaptureFacts> = {}) => facts({ belts: [RAIL_BELT], ...over });

  it('reads a 1 px rail beside a 3 px outline, reports the ratio 1:3, and the grade passes', () => {
    const img = blank();
    outline(img, SOLID3);
    railBelt(img, 1);
    const f = railFacts();
    const row = measureRailWidth(img, f, RAIL_BELT, outlineWidthOf(measureCapture(img, f)));
    expect(row.rail).toMatchObject({ measured: true, core: 1 });
    expect(row.outline).toMatchObject({ measured: true, core: 3 });
    expect(row.ratio).toBe('1:3');
    expect(gradeRailVsOutline([row], AA_OFF_AT_1).offenders).toEqual([]);
  });

  it('fails a 4 px rail beside a 3 px outline', () => {
    const img = blank();
    outline(img, SOLID3);
    railBelt(img, 4);
    const f = railFacts();
    const row = measureRailWidth(img, f, RAIL_BELT, outlineWidthOf(measureCapture(img, f)));
    expect(row.rail).toMatchObject({ measured: true, core: 4 });
    expect(gradeRailVsOutline([row], AA_OFF_AT_1).offenders).toEqual([expect.objectContaining({ key: '8:rail', unmeasured: false })]);
  });

  it('reads a rail fully under cables as not measured, and the grade counts it as unmeasured', () => {
    const img = blank();
    outline(img, SOLID3);
    railBelt(img, 1);
    const f = railFacts({ cables: [[{ x: 30, y: 102 }, { x: 100, y: 102 }], [{ x: 30, y: 121 }, { x: 100, y: 121 }]] });
    const row = measureRailWidth(img, f, RAIL_BELT, outlineWidthOf(measureCapture(img, f)));
    expect(row.rail.measured).toBe(false);
    expect(gradeRailVsOutline([row], AA_OFF_AT_1).offenders).toEqual([expect.objectContaining({ key: '8:rail', unmeasured: true })]);
  });
});

/**
 * A 1x1 machine on cell (2,2) with an Out on its east side, and a belt whose Tail plugs into it. At
 * scale 0.25 a cell is 8 px and the cap sits at device (24, 20).
 */
const CAP_NODE: CaptureNode = {
  id: 1,
  kind: 0,
  state: state_tag.IDLE,
  cells: [[2, 2]],
  ports: [{ index: 0, cell_x: 2, cell_y: 2, side: 1, role: 1 }],
  isLabel: false,
  glyph: null,
};
const CAP_BELT: CaptureBelt = { id: 7, tiles: [straight(3, 2), straight(4, 2)], docks: [{ end: 'Tail', node: 1, port: 0 }], collars: [] };
const capFacts = (over: Partial<CaptureFacts> = {}) => facts({ camera: { x: 0, y: 0, scale: 0.25 }, nodes: [CAP_NODE], belts: [CAP_BELT], ...over });

function capDisc(img: DecodedImage, diameter: number): void {
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 48; x++) if (Math.hypot(x + 0.5 - 24, y + 0.5 - 20) <= diameter / 2) paint(img, x, y, LOCKED_SKIN.palette.ramp[4]);
  }
}

/**
 * A square cap `n` device px on a side around device (`cx`, `cy`), so the scan one pixel out from
 * the centre reads exactly `n` pixels of it. A disc that small rounds differently on each row.
 */
function capBlock(img: DecodedImage, cx: number, cy: number, n: number, colour: number = LOCKED_SKIN.palette.ramp[4]): void {
  const lo = Math.floor(n / 2);
  fillRect(img, cx - lo, cy - lo, cx - lo + n - 1, cy - lo + n - 1, colour);
}

/** The cap check's size zooms past 0.25: 0.75 at ratio 1, where a cell is 24 px and the table allows ceil(12 x 0.75) + 1 = 10. */
const AT_THREE_QUARTERS: CaptureCell = { dpr: 1, aa: 'off', zoom: 0.75 };

describe('cap in cell: a belt end cap no wider than one cell, nor than the size table allows', () => {
  it('passes a 3 px cap in an 8 px cell at 0.25, on the cell and on the table bound of 4 px', () => {
    const img = blank();
    capBlock(img, 24, 20, 3);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ beltId: 7, n: 1, end: 'Tail', mark: 'cap', cellPx: 8, tablePx: 4 });
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 3 });
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([]);
  });

  it('fails a 12 px cap in an 8 px cell at 0.25 on both the cell and the table bound', () => {
    const img = blank();
    capDisc(img, 12);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 12 });
    const offenders = gradeCapInCell(rows, AT_QUARTER).offenders;
    expect(offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: false })]);
    expect(offenders[0].text).toMatch(/12 device px wide in a cell of 8 px/);
    expect(offenders[0].text).toMatch(/over the size table's 4 px/);
  });

  it('at 0.75 passes a 9 px cap in a 24 px cell, and fails a 16 px cap on the table bound of 10 px though it fits the cell', () => {
    const at = capFacts({ camera: { x: 0, y: 0, scale: 0.75 } });
    const nine = blank();
    capBlock(nine, 72, 60, 9);
    const fits = measureCapWidth(nine, at, CAP_BELT);
    expect(fits[0]).toMatchObject({ cellPx: 24, tablePx: 10 });
    expect(fits[0].cap).toMatchObject({ measured: true, widthPx: 9 });
    expect(gradeCapInCell(fits, AT_THREE_QUARTERS).offenders).toEqual([]);

    // 16 px centred on the pixel corner at (72, 60), as a drawn cap is.
    const sixteen = blank();
    capBlock(sixteen, 72, 60, 16);
    const wide = measureCapWidth(sixteen, at, CAP_BELT);
    expect(wide[0].cap).toMatchObject({ measured: true, widthPx: 16 });
    const offenders = gradeCapInCell(wide, AT_THREE_QUARTERS).offenders;
    expect(offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: false })]);
    expect(offenders[0].text).toMatch(/over the size table's 10 px/);
    expect(offenders[0].text).not.toMatch(/in a cell of/);
  });

  // The band beside the cap: the two tiles' lane, device x 24 to 39 and rows 18 to 22 at scale
  // 0.25. The band is read on device x 30 and 31, the end tile past its centre tick and its stem.
  const paintLane = (img: DecodedImage) => fillRect(img, 24, 18, 39, 22, LOCKED_SKIN.palette.ramp[1]);

  it('fails a cap whose centre colour is within MIN_CONTRAST of the band beside it along the belt', () => {
    const img = blank();
    paintLane(img);
    // 28 from the band but 57 from the board, so the width scan still finds the cap.
    capBlock(img, 24, 20, 3, 0x3a3f4a);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    // The width scan reads the lane rows beside it as cap too, which is what a cap this close to the band looks like.
    expect(rows[0].cap).toMatchObject({ measured: true });
    expect(rows[0].band).toMatchObject({ read: true, centre: 0x3a3f4a, band: LOCKED_SKIN.palette.ramp[1] });
    const offenders = gradeCapInCell(rows, AT_QUARTER).offenders;
    expect(offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: false })]);
    expect(offenders[0].text).toMatch(/from the band beside it along the belt/);
  });

  it('passes the In cap 0x565f70 against the band 0x2a2f3a, 84.6 apart', () => {
    const img = blank();
    paintLane(img);
    capBlock(img, 24, 20, 3, LOCKED_SKIN.palette.ramp[3]);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows[0].band).toMatchObject({ read: true, centre: 0x565f70, band: 0x2a2f3a, distance: 84.593 });
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([]);
  });

  it('counts a band whose sampling box is fully under a mask as unmeasured', () => {
    const img = blank();
    paintLane(img);
    capBlock(img, 24, 20, 3, LOCKED_SKIN.palette.ramp[3]);
    // A dot at device (32, 20) covers the band's sampling box: the box is fully masked.
    const rows = measureCapWidth(img, capFacts({ itemDots: [{ x: 128, y: 80 }] }), CAP_BELT);
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 3 });
    expect(rows[0].band).toMatchObject({ read: false });
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: true })]);
  });

  it('scans a north port cap off the grid line that covers the two rows either side of a whole-pixel cell edge', () => {
    // The same machine with an In on its north side and the belt running north, at zoom 0.5, where
    // a cap is 6 device px across. An In cap is `ramp[3]`, close enough to the major grid line's
    // `ramp[2]` that the grid reads as cap ink. The cell edge sits on device row 32, and a major
    // grid line drawn there covers rows 31 and 32; the scan runs on row 30, one pixel further out.
    const node: CaptureNode = { ...CAP_NODE, ports: [{ index: 0, cell_x: 2, cell_y: 2, side: 0, role: 0 }] };
    const belt: CaptureBelt = { id: 7, tiles: [straight(2, 0, 1), straight(2, 1, 1)], docks: [{ end: 'Head', node: 1, port: 0 }], collars: [] };
    const img = blank();
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 80; x++) if (Math.hypot(x + 0.5 - 40, y + 0.5 - 32) <= 3) paint(img, x, y, LOCKED_SKIN.palette.ramp[3]);
    }
    for (let x = 0; x < SIZE; x++) {
      for (const y of [31, 32]) if (Math.hypot(x + 0.5 - 40, y + 0.5 - 32) > 3) paint(img, x, y, LOCKED_SKIN.palette.ramp[2]);
    }
    const rows = measureCapWidth(img, capFacts({ camera: { x: 0, y: 0, scale: 0.5 }, nodes: [node], belts: [belt] }), belt);
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 6, offsetPx: 1 });
    expect(gradeCapInCell(rows, { dpr: 1, aa: 'off', zoom: 0.5 }).offenders).toEqual([]);
  });

  it('scans a cap too small to reach one pixel out on the first pixel row outside the machine side', () => {
    // At zoom 0.25 a cap is 3 device px across, so no pixel of it lies on the row one pixel further
    // out. The machine's block covers the inner half of the cap, as the low-zoom machine does.
    const img = blank();
    fillRect(img, 16, 16, 23, 23, 0x85bc4e);
    fillRect(img, 24, 19, 24, 20, LOCKED_SKIN.palette.ramp[4]);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 2, offsetPx: 0 });
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([]);
  });

  // At scale 0.25 the end tile's rails sit on device rows 17 and 22 and its lane between them on
  // rows 18 to 21. An Out cap and a rail are both ramp[4].
  const paintRails = (img: DecodedImage) => {
    fillRect(img, 24, 17, 39, 17, LOCKED_SKIN.palette.ramp[4]);
    fillRect(img, 24, 22, 39, 22, LOCKED_SKIN.palette.ramp[4]);
  };

  it('reads an Out cap that fills the lane up to its own rails as the lane wide, not the rails as more cap', () => {
    const img = blank();
    paintRails(img);
    fillRect(img, 24, 18, 25, 21, LOCKED_SKIN.palette.ramp[4]);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 4, offsetPx: 0 });
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([]);
  });

  it('reads a 6 px Out cap that covers its rails in full, from its radius along the stem side', () => {
    // Across the lane it ends on the rails' outer edges, which alone would read 4 px.
    const img = blank();
    paintRails(img);
    fillRect(img, 21, 17, 26, 22, LOCKED_SKIN.palette.ramp[4]);
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows[0].cap).toMatchObject({ measured: true, widthPx: 6 });
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: false })]);
  });

  it('reads a cap under an item dot as not measured, and the grade counts it as unmeasured', () => {
    const img = blank();
    capDisc(img, 12);
    const rows = measureCapWidth(img, capFacts({ itemDots: [{ x: 96, y: 80 }] }), CAP_BELT);
    expect(rows[0].cap.measured).toBe(false);
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: true })]);
  });
});

// --- item dots against the size table (dot-in-cell, STRK-03, plan 108-06) ----------------------

const DOT_INK = LOCKED_SKIN.palette.accents.item;

/**
 * Item dot facts: no machine, scale `scale`, ratio 1, one dot per world point. At scale 0.25 the
 * world point (96, 80) lands on device (24, 20), a pixel corner as a drawn dot's snapped centre is.
 */
const dotFacts = (scale: number, dots: { x: number; y: number }[], over: Partial<CaptureFacts> = {}) =>
  facts({ camera: { x: 0, y: 0, scale }, nodes: [], itemDots: dots, ...over });

/** A square dot `n` device px on a side around the pixel corner (`cx`, `cy`), so both runs through its centre read `n`. */
function dotBlock(img: DecodedImage, cx: number, cy: number, n: number, colour: number = DOT_INK): void {
  const lo = Math.floor(n / 2);
  fillRect(img, cx - lo, cy - lo, cx - lo + n - 1, cy - lo + n - 1, colour);
}

describe('dot in cell: an item dot no wider than its cell, nor than the size table allows', () => {
  it('at 0.25 and ratio 1 passes a 3 px dot and a 4 px dot (the bound, ceil(2.8) + 1), and fails a 5 px dot', () => {
    for (const [n, fails] of [
      [3, false],
      [4, false],
      [5, true],
    ] as const) {
      const img = blank();
      dotBlock(img, 24, 20, n);
      const f = dotFacts(0.25, [{ x: 96, y: 80 }]);
      const width = measureDotWidth(img, f, f.itemDots[0]);
      expect(width, `${n} px`).toMatchObject({ measured: true, widthPx: n });
      const tile = measureTileProperties(img, f);
      expect(tile.subjects['dot-in-cell']).toEqual(['dot-0']);
      expect(tile.measurements['dot-in-cell']).toEqual([expect.objectContaining({ dot: 0, cellPx: 8, tablePx: 4 })]);
      const offenders = gradeDotInCell(tile.measurements['dot-in-cell'], AT_QUARTER).offenders;
      if (!fails) expect(offenders, `${n} px`).toEqual([]);
      else {
        expect(offenders).toEqual([expect.objectContaining({ key: 'dot-0', unmeasured: false })]);
        expect(offenders[0].text).toMatch(/5 device px wide, over the size table's 4 px/);
      }
    }
  });

  it('at 0.5 passes a 7 px dot (the bound, ceil(5.6) + 1) and fails an 8 px dot', () => {
    for (const [n, fails] of [
      [7, false],
      [8, true],
    ] as const) {
      const img = blank();
      dotBlock(img, 48, 40, n);
      const tile = measureTileProperties(img, dotFacts(0.5, [{ x: 96, y: 80 }]));
      const rows = tile.measurements['dot-in-cell'];
      expect(rows).toEqual([expect.objectContaining({ dot: 0, cellPx: 16, tablePx: 7, width: expect.objectContaining({ measured: true, widthPx: n }) })]);
      const offenders = gradeDotInCell(rows, AT_HALF).offenders;
      expect(offenders.length, `${n} px`).toBe(fails ? 1 : 0);
    }
  });

  it('fails a dot far over the bound as at least 5 px, its scan cut at ceil(4 / 2) pixels each way', () => {
    const img = blank();
    dotBlock(img, 24, 20, 9);
    const tile = measureTileProperties(img, dotFacts(0.25, [{ x: 96, y: 80 }]));
    expect(tile.measurements['dot-in-cell'][0].width).toMatchObject({ measured: true, widthPx: 5, atLeast: true });
    const offenders = gradeDotInCell(tile.measurements['dot-in-cell'], AT_QUARTER).offenders;
    expect(offenders).toHaveLength(1);
    expect(offenders[0].text).toMatch(/at least 5 device px wide, over the size table's 4 px in a cell of 8 px/);
  });

  it('holds the bound under the cell at every quantum the capture set boots at, so a dot within it fits its cell', () => {
    for (const boot of CAPTURE_BOOTS) {
      for (const zoom of [0.25, 0.5, 0.75]) {
        const q = boot.dpr * zoom;
        expect(Math.ceil(0.35 * CELL * q) + 1, `dpr ${boot.dpr} zoom ${zoom}`).toBeLessThan(CELL * q);
      }
    }
  });

  it('reads each of a row of touching dots along a belt by its run across the belt, not the merged run along it', () => {
    // At 0.25 the slot pitch is 2 device px and a dot is about 3 across, so a full belt's dots touch.
    const img = blank();
    for (let k = 0; k < 4; k++) dotBlock(img, 20 + 2 * k, 20, 3);
    const f = dotFacts(0.25, [0, 1, 2, 3].map((k) => ({ x: 80 + 8 * k, y: 80 })));
    const rows = measureTileProperties(img, f).measurements['dot-in-cell'];
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r.width).toMatchObject({ measured: true, widthPx: 3 });
    expect(gradeDotInCell(rows, AT_QUARTER).offenders).toEqual([]);
  });

  it('counts a dot with no dot ink at its centre as an unmeasured offender', () => {
    const tile = measureTileProperties(blank(), dotFacts(0.25, [{ x: 96, y: 80 }]));
    expect(tile.measurements['dot-in-cell']).toEqual([expect.objectContaining({ width: expect.objectContaining({ measured: false }) })]);
    expect(gradeDotInCell(tile.measurements['dot-in-cell'], AT_QUARTER).offenders).toEqual([expect.objectContaining({ key: 'dot-0', unmeasured: true })]);
  });

  it('skips a dot under a cable, a label or a machine: it is not a subject, and with no other dot the cell has none', () => {
    const img = blank();
    dotBlock(img, 24, 20, 5);
    const under: Partial<CaptureFacts>[] = [
      { cables: [[{ x: 64, y: 80 }, { x: 128, y: 80 }]] },
      { nodes: [{ ...NODE, id: 4, cells: [[3, 2]], isLabel: true }] },
      { nodes: [{ ...NODE, id: 5, cells: [[3, 2]] }] },
    ];
    for (const over of under) {
      const tile = measureTileProperties(img, dotFacts(0.25, [{ x: 96, y: 80 }], over));
      expect(tile.subjects['dot-in-cell'], JSON.stringify(over)).toEqual([]);
      expect(gradeCell('dot-in-cell', AT_QUARTER, [tile]).offenders).toEqual([expect.objectContaining({ key: 'no-subjects', unmeasured: true })]);
    }
  });

  it('a dot that a chrome panel covers in every tile is a never-clear offender, never a pass', () => {
    const img = blank();
    dotBlock(img, 24, 20, 3);
    const tile = measureTileProperties(img, dotFacts(0.25, [{ x: 96, y: 80 }], { panels: [{ left: 16, top: 12, width: 20, height: 20 }] }));
    expect(tile.subjects['dot-in-cell']).toEqual(['dot-0']);
    expect(tile.measurements['dot-in-cell']).toEqual([]);
    expect(gradeCell('dot-in-cell', AT_QUARTER, [tile]).offenders).toEqual([expect.objectContaining({ key: 'dot-0:never-clear', unmeasured: true })]);
  });

  it('is graded at zooms 0.25, 0.5 and 0.75 only, at every boot', () => {
    const zooms = [...new Set(gradingCells('dot-in-cell').map((c) => c.zoom))];
    expect(zooms).toEqual([0.25, 0.5, 0.75]);
    expect(gradingCells('dot-in-cell')).toHaveLength(3 * CAPTURE_BOOTS.length);
  });
});

// --- every grading cell fails when it finds nothing to grade -----------------------------------

describe('a cell with no subject for its property fails', () => {
  const noSubject = (property: Parameters<typeof gradeCell>[0], cell: CaptureCell, tile: TileRecord) => {
    const g = gradeCell(property, cell, [tile]);
    expect(g.offenders).toEqual([expect.objectContaining({ key: 'no-subjects', unmeasured: true })]);
  };
  const passes = (property: Parameters<typeof gradeCell>[0], cell: CaptureCell, tile: TileRecord) => {
    expect(gradeCell(property, cell, [tile]).offenders).toEqual([]);
  };

  it('no subjects, outline-sides: a cell with no machine fails, and one clean machine passes', () => {
    noSubject('outline-sides', AA_OFF_AT_1, measureTileProperties(blank(), facts({ nodes: [] })));
    const img = blank();
    outline(img, SOLID3);
    passes('outline-sides', AA_OFF_AT_1, measureTileProperties(img, facts()));
  });

  it('no subjects, glyph-strokes: a cell with no Factory glyph fails, and one clean glyph passes', () => {
    noSubject('glyph-strokes', BOOT_OFF, measureTileProperties(blank(), facts()));
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3);
    passes('glyph-strokes', BOOT_OFF, measureTileProperties(img, glyphFacts()));
  });

  it('no subjects, fault-ring: a cell with no fault port fails, and one clean ring passes', () => {
    noSubject('fault-ring', AT_HALF, measureTileProperties(blank(), facts()));
    const img = blank();
    ring(img);
    passes('fault-ring', AT_HALF, measureTileProperties(img, ringFacts()));
  });

  it('no subjects, belt-dash: a cell with no straight tile fails, and one clean straight tile passes', () => {
    noSubject('belt-dash', AA_OFF_AT_1, measureTileProperties(blank(), facts({ nodes: [] })));
    const one: CaptureBelt = { ...DASH_BELT, tiles: [straight(1, 1)] };
    const img = blank();
    dashBelt(img);
    passes('belt-dash', AA_OFF_AT_1, measureTileProperties(img, facts({ nodes: [], belts: [one] })));
  });

  it('no subjects, rail-vs-outline: a cell with a rail and no outline to compare it with fails, and a clean pair passes', () => {
    const rails = blank();
    railBelt(rails, 1);
    noSubject('rail-vs-outline', AA_OFF_AT_1, measureTileProperties(rails, facts({ nodes: [], belts: [RAIL_BELT] })));
    noSubject('rail-vs-outline', AA_OFF_AT_1, measureTileProperties(blank(), facts()));
    const img = blank();
    outline(img, SOLID3);
    railBelt(img, 1);
    passes('rail-vs-outline', AA_OFF_AT_1, measureTileProperties(img, facts({ belts: [RAIL_BELT] })));
  });

  it('no subjects, cap-in-cell: a cell with no belt end cap or collar fails, and one clean cap passes', () => {
    noSubject('cap-in-cell', AT_QUARTER, measureTileProperties(blank(), capFacts({ belts: [{ ...CAP_BELT, docks: [] }] })));
    const img = blank();
    capBlock(img, 24, 20, 3);
    passes('cap-in-cell', AT_QUARTER, measureTileProperties(img, capFacts()));
  });

  it('no subjects, belt-band: a cell with no straight tile fails, and one clean straight tile passes', () => {
    noSubject('belt-band', AA_OFF_AT_1, measureTileProperties(blank(), facts({ nodes: [] })));
    const one: CaptureBelt = { ...DASH_BELT, tiles: [straight(1, 1)] };
    const img = blank();
    bandBelt(img);
    passes('belt-band', AA_OFF_AT_1, measureTileProperties(img, facts({ nodes: [], belts: [one] })));
  });

  it('no subjects, dot-in-cell: a cell with no item dot fails, and one clean dot passes', () => {
    noSubject('dot-in-cell', AT_QUARTER, measureTileProperties(blank(), dotFacts(0.25, [])));
    const img = blank();
    dotBlock(img, 24, 20, 3);
    passes('dot-in-cell', AT_QUARTER, measureTileProperties(img, dotFacts(0.25, [{ x: 96, y: 80 }])));
  });

  it('declared cell: no subjects, glyph-strokes: throws and never reaches the expected-failure mark', () => {
    const row: DeclaredDefect = {
      property: 'glyph-strokes',
      dpr: 1,
      aa: 'off',
      zoom: 'boot',
      fixes: 'STRK-01',
      offenders: ['1:leg-1'],
      kinds: ['width'],
      why: 'machine 1 leg-1 reads core 2 against 3',
    };
    const empty = measureTileProperties(blank(), facts());
    let marked = false;
    expect(() =>
      runGradeCell(BOOT_OFF, row, (cell) => gradeCell('glyph-strokes', cell, [empty]), () => {
        marked = true;
      }),
    ).toThrow(/no-subjects was not measured/);
    expect(marked).toBe(false);
  });

  it('a subject the scene holds that no tile measured is an unmeasured offender, never a pass', () => {
    const img = blank(GLYPH_SIZE);
    glyph(img, LEG3);
    const tile = measureTileProperties(img, glyphFacts({ panels: [{ left: 0, top: 0, width: 20, height: 20 }] }));
    expect(tile.subjects['glyph-strokes']).toEqual(['1']);
    expect(tile.measurements['glyph-strokes']).toEqual([]);
    expect(gradeCell('glyph-strokes', BOOT_OFF, [tile]).offenders).toEqual([expect.objectContaining({ key: '1:never-clear', unmeasured: true })]);
  });
});

// --- measuring bugs the first live runs found (plan 107-07, Task 1 step 8) -----------------------

describe('measuring bugs found on the live board', () => {
  it('reads an antialiased 1.5 px ring as at least 1 px wide on every ray, diagonals included', () => {
    // Area coverage from 8x8 subsamples per pixel, the way MSAA blends a thin stroke. Scale 1:
    // core radius 2, the ring at the curved-stroke floor, 4.25 to 5.75 px, centred where the
    // renderer puts it: the anchor (16, 32.5) snapped to (16, 33), device (64, 40.5) after the pan.
    const img = blank();
    const cx = 64;
    const cy = 40.5;
    for (let y = 30; y < 50; y++) {
      for (let x = 54; x < 74; x++) {
        let inside = 0;
        for (let sy = 0; sy < 8; sy++) {
          for (let sx = 0; sx < 8; sx++) {
            const d = Math.hypot(x + (sx + 0.5) / 8 - cx, y + (sy + 0.5) / 8 - cy);
            if (d <= 2 || (d >= 4.25 && d <= 5.75)) inside++;
          }
        }
        if (inside > 0) paint(img, x, y, blend(NUB_INK, inside / 64));
      }
    }
    const row = measureFaultRing(img, ringFacts({ camera: { x: 48, y: 7.5, scale: 1 } }), RING_NODE, PORT);
    expect(row.ring).toMatchObject({ measured: true, gaps: 0, holeClosed: 0 });
    if (!row.ring.measured) throw new Error('not measured');
    expect(row.ring.minEffective).toBeGreaterThanOrEqual(1);
    expect(gradeFaultRing([row], { dpr: 1, aa: 'shipped', zoom: 1 }, true).offenders).toEqual([]);
  });

  it('reads caps merged into one blob along a machine side as wider than the cell, not as unmeasured', () => {
    // Three 12 px Out caps one cell (8 px) apart down the east side: one light column with no floor on the scan.
    const img = blank();
    for (const cyDev of [12, 20, 28]) {
      for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) if (Math.hypot(x + 0.5 - 24, y + 0.5 - cyDev) <= 6) paint(img, x, y, LOCKED_SKIN.palette.ramp[4]);
    }
    const rows = measureCapWidth(img, capFacts(), CAP_BELT);
    expect(rows[0].cap.measured).toBe(true);
    if (!rows[0].cap.measured) throw new Error('not measured');
    expect(rows[0].cap.widthPx).toBeGreaterThan(8);
    expect(gradeCapInCell(rows, AT_QUARTER).offenders).toEqual([expect.objectContaining({ key: '7:collar-1', unmeasured: false })]);
  });

  it('reads the rails of a two-tile belt plugged at both ends, between the plug stems', () => {
    // Belt 8 on cells (1,3) and (2,3), Tail plugged into an Out east of cell (0,3) and Head into an In west of cell (3,3).
    const img = blank();
    outline(img, SOLID3);
    railBelt(img, 1);
    const stem = LOCKED_SKIN.palette.ramp[1];
    fillRect(img, 32, 108, 95, 115, stem);
    const src: CaptureNode = { id: 2, kind: 0, state: state_tag.IDLE, cells: [[0, 3]], ports: [{ index: 0, cell_x: 0, cell_y: 3, side: 1, role: 1 }], isLabel: false, glyph: null };
    const dst: CaptureNode = { id: 3, kind: 7, state: state_tag.IDLE, cells: [[3, 3]], ports: [{ index: 0, cell_x: 3, cell_y: 3, side: 3, role: 0 }], isLabel: false, glyph: null };
    const plugged: CaptureBelt = { ...RAIL_BELT, docks: [{ end: 'Head', node: 3, port: 0 }, { end: 'Tail', node: 2, port: 0 }] };
    const f = facts({ nodes: [NODE, src, dst], belts: [plugged] });
    const row = measureRailWidth(img, f, plugged, outlineWidthOf(measureCapture(img, facts())));
    // Three lines per rail per tile, all clear of the stems that run between the rails.
    expect(row.rail).toMatchObject({ measured: true, core: 1, lines: 12, skipped: 0 });
  });
});

// --- STRK-01's fringe half in every cell, and the rule chosen by the live context (review CR-01) --

describe('the grey-fringe rule and the live antialiasing state', () => {
  /** One machine whose four sides each read this core, fringe and effective width. */
  const machineReading = (core: number, fringe: number, effective: number[]): MachineOutline => {
    const side = (e: number) => ({ measured: true as const, core, fringe, effective: e, lines: 5, skipped: 0 });
    return { nodeId: 1, kind: 2, quantum: 1, sides: { top: side(effective[0]), right: side(effective[1]), bottom: side(effective[2]), left: side(effective[3]) } };
  };
  /** A tile record holding only that machine, as a context with this `antialias` reported it. */
  const tileOf = (m: MachineOutline, antialias: boolean | null): TileRecord => ({
    scene: [{ nodeId: m.nodeId, kind: m.kind }],
    gl: { antialias, samples: antialias === true ? 4 : 0 },
    subjects: { 'outline-sides': [String(m.nodeId)], 'glyph-strokes': [], 'fault-ring': [], 'belt-dash': [], 'rail-vs-outline': [], 'cap-in-cell': [], 'belt-band': [], 'dot-in-cell': [], 'overlay-rings': [], 'alert-ring': [] },
    measurements: { 'outline-sides': [m], 'glyph-strokes': [], 'fault-ring': [], 'belt-dash': [], 'rail-vs-outline': [], 'cap-in-cell': [], 'belt-band': [], 'dot-in-cell': [], 'overlay-rings': [], 'alert-ring': [] },
  });

  it('fails an off cell whose four sides read core 3 fringe 2, which the cores alone would pass', () => {
    const fringed = machineReading(3, 2, [4, 4, 4, 4]);
    const g = gradeOutlineSides([fringed], AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['1:top', '1:right', '1:bottom', '1:left']);
    expect(g.offenders.every((o) => !o.unmeasured && o.text.includes('grey fringe'))).toBe(true);
    // Its crisp twin passes, and away from zoom 1 and the boot zooms the fringe isn't promised.
    expect(gradeOutlineSides([machineReading(3, 0, [3, 3, 3, 3])], AA_OFF_AT_1, false).offenders).toEqual([]);
    expect(gradeOutlineSides([fringed], { dpr: 1, aa: 'off', zoom: 2 }, false).offenders).toEqual([]);
  });

  it('fails a fringed glyph leg in an off cell, and passes its crisp twin', () => {
    const leg = (name: string, fringe: number): GlyphLegRow => ({
      nodeId: 1,
      leg: name,
      segment: 'H',
      width: { measured: true as const, core: 2, fringe, effective: 2 + fringe / 2, lines: 3, skipped: 0 },
      quantum: 1,
      fitScale: 1,
      strokeWidth: 2,
    });
    const crisp = [leg('leg-0', 0), leg('leg-1', 0)];
    const fringed = [leg('leg-0', 1), leg('leg-1', 0)];
    expect(gradeGlyphStrokes(crisp, BOOT_OFF, false).offenders).toEqual([]);
    const g = gradeGlyphStrokes(fringed, BOOT_OFF, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['1:leg-0']);
    expect(g.offenders[0].text).toContain('grey fringe');
  });

  it('grades by the antialias the tiles measured, not by the cell label', () => {
    // Equal cores and no fringe, but effective widths 0.5 px apart: the unantialiased rule passes
    // it and the antialiased rule fails it.
    const m = machineReading(3, 0, [3, 3, 3, 2.5]);
    const offLabel: CaptureCell = { dpr: 1, aa: 'off', zoom: 2 };
    const shippedLabel: CaptureCell = { dpr: 1, aa: 'shipped', zoom: 2 };
    expect(gradeCell('outline-sides', offLabel, [tileOf(m, false)]).offenders).toEqual([]);
    expect(gradeCell('outline-sides', offLabel, [tileOf(m, true)]).offenders.map((o) => o.key)).toEqual(['1:left']);
    expect(gradeCell('outline-sides', shippedLabel, [tileOf(m, false)]).offenders).toEqual([]);
    expect(gradeCell('outline-sides', shippedLabel, [tileOf(m, true)]).offenders.map((o) => o.key)).toEqual(['1:left']);
  });

  it('grades nothing when the tiles report no antialias, or disagree', () => {
    const m = machineReading(3, 0, [3, 3, 3, 3]);
    expect(liveAntialias([tileOf(m, true), tileOf(m, true)])).toBe(true);
    expect(liveAntialias([tileOf(m, false)])).toBe(false);
    for (const tiles of [[tileOf(m, null)], [tileOf(m, false), tileOf(m, true)]]) {
      const g = gradeCell('outline-sides', AA_OFF_AT_1, tiles);
      expect(g.offenders).toEqual([expect.objectContaining({ key: 'antialias-unknown', unmeasured: true })]);
    }
  });
});

// --- each capture test's ceiling, and the ceilings against the global limit (review WR-05) -------

describe('the capture tests time limits', () => {
  it('gives every boot a ceiling, and the ceilings with the rest of the run fit the 120 min global limit', () => {
    expect(CAPTURE_GLOBAL_TIMEOUT_MS).toBe(120 * 60_000);
    expect(captureLimitProblems()).toEqual([]);
    for (const boot of CAPTURE_BOOTS) expect(captureBootCeilingMs(boot)).toBeGreaterThan(0);
  });

  it('gives the antialiased shipped boot of each ratio the longer ceiling, measured for antialiasing on', () => {
    // The times were measured when antialiasing on was the slower, flagged boot; the ceilings
    // follow the work, so ratio 2 shipped, the slowest boot, keeps the longest.
    expect(CAPTURE_BOOT_CEILING_MS).toEqual({
      'dpr1-aa-shipped': 564_000,
      'dpr1-aa-off': 480_000,
      'dpr1.181793212890625-aa-shipped': 732_000,
      'dpr1.181793212890625-aa-off': 598_000,
      'dpr2-aa-shipped': 2_654_000,
      'dpr2-aa-off': 1_777_000,
    });
    for (const dpr of [...new Set(CAPTURE_BOOTS.map((b) => b.dpr))]) {
      expect(captureBootCeilingMs({ dpr, aa: 'shipped' })).toBeGreaterThan(captureBootCeilingMs({ dpr, aa: 'off' }));
    }
    const longest = Math.max(...Object.values(CAPTURE_BOOT_CEILING_MS));
    expect(captureBootCeilingMs({ dpr: 2, aa: 'shipped' })).toBe(longest);
  });

  it('checks the ceilings against the globalTimeout the capture config really sets', () => {
    // The config keeps its own literal, so this reads it rather than having the config import it.
    const config = readFileSync(fileURLToPath(new URL('../../playwright.capture.config.ts', import.meta.url)), 'utf8');
    const m = /^\s*globalTimeout: (\d+) \* 60_000,$/m.exec(config);
    expect(m, 'playwright.capture.config.ts sets globalTimeout as <minutes> * 60_000').not.toBeNull();
    expect(Number(m?.[1]) * 60_000).toBe(CAPTURE_GLOBAL_TIMEOUT_MS);
  });

  it('names ceilings that sum past the global limit, a boot with no ceiling and a ceiling for no boot', () => {
    const ratio2Shipped = bootId({ dpr: 2, aa: 'shipped' });
    // One minute past the slack the ceilings leave today.
    const slack = CAPTURE_GLOBAL_TIMEOUT_MS - CAPTURE_OTHER_SHARE_MS - Object.values(CAPTURE_BOOT_CEILING_MS).reduce((a, b) => a + b, 0);
    const over = captureLimitProblems({ ...CAPTURE_BOOT_CEILING_MS, [ratio2Shipped]: CAPTURE_BOOT_CEILING_MS[ratio2Shipped] + slack + 60_000 });
    expect(over).toEqual([expect.stringContaining('over the 120 min globalTimeout')]);
    const missing = Object.fromEntries(Object.entries(CAPTURE_BOOT_CEILING_MS).filter(([id]) => id !== ratio2Shipped));
    expect(captureLimitProblems(missing)).toEqual([`boot ${ratio2Shipped} has no ceiling`]);
    expect(() => captureBootCeilingMs({ dpr: 2, aa: 'shipped' }, missing)).toThrow(/has no entry/);
    expect(captureLimitProblems({ ...CAPTURE_BOOT_CEILING_MS, 'dpr3-aa-shipped': 60_000 })).toEqual(
      expect.arrayContaining(['the ceiling for dpr3-aa-shipped belongs to no boot']),
    );
  });
});

// ---------------------------------------------------------------------------
// Overlay rings and the alert ring (plan 108-07)
// ---------------------------------------------------------------------------

const BUILD = LOCKED_SKIN.palette.accents.build;
const FAULT = LOCKED_SKIN.palette.accents.fault;
const DISC = LOCKED_SKIN.palette.ramp[1];
const HOVER_INK = LOCKED_SKIN.palette.ramp[4];

/** A one-cell idle machine on cell (1,1): world px 32 to 64, the chassis on pixels 34 to 36 and 59 to 61. */
const HOVER_NODE: CaptureNode = { id: 6, kind: 7, state: state_tag.IDLE, cells: [[1, 1]], ports: [], isLabel: false, glyph: null };

/** The hover ring plus the chassis, merged: one more pixel outside the chassis, 33 to 36 and 59 to 62. */
const MERGED4 = [HOVER_INK, HOVER_INK, HOVER_INK, HOVER_INK];

describe('overlay rings: the hover ring beside its chassis', () => {
  it('passes a merged run of hover ring and chassis equal on four sides with no fringe, and fails one side a pixel thinner, naming it', () => {
    const img = blank();
    outline(img, MERGED4, {}, 33, 62);
    const f = facts({ nodes: [HOVER_NODE] });
    const rows = measureOverlayRings(img, f, { hover: HOVER_NODE.id });
    const hover = rows.find((r) => r.subject === 'hover') as OverlaySidesRow;
    expect(hover.sides.left).toMatchObject({ measured: true, core: 4, fringe: 0 });
    expect(hover.sides.right).toMatchObject({ measured: true, core: 4, fringe: 0 });
    expect(gradeOverlayRings(rows, AA_OFF_AT_1, false).offenders).toEqual([]);
    expect(gradeOverlayRings(rows, BOOT_OFF, false).offenders).toEqual([]);

    const thin = blank();
    outline(thin, MERGED4, { right: [FLOOR, HOVER_INK, HOVER_INK, HOVER_INK] }, 33, 62);
    const thinRows = measureOverlayRings(thin, f, { hover: HOVER_NODE.id });
    const g = gradeOverlayRings(thinRows, AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => [o.key, o.unmeasured])).toEqual([[`hover:${HOVER_NODE.id}:right`, false]]);
    expect(g.offenders[0].text).toMatch(/right/);
  });

  it('fails a chassis with no hover ring beside it: four equal sides, but no wider than the chassis alone', () => {
    const img = blank();
    outline(img, SOLID3, {}, 34, 61);
    const rows = measureOverlayRings(img, facts({ nodes: [HOVER_NODE] }), { hover: HOVER_NODE.id });
    const g = gradeOverlayRings(rows, AA_OFF_AT_1, false);
    expect(g.offenders.map((o) => o.key)).toEqual(['top', 'right', 'bottom', 'left'].map((s) => `hover:${HOVER_NODE.id}:${s}`));
    expect(g.offenders.every((o) => !o.unmeasured)).toBe(true);
  });

  it('at zoom 0.5, where sides are not held equal, still fails a chassis with no hover ring beside it, and passes one with the ring', () => {
    const bare = blank();
    outline(bare, SOLID3, {}, 34, 61);
    const g = gradeOverlayRings(measureOverlayRings(bare, facts({ nodes: [HOVER_NODE] }), { hover: HOVER_NODE.id }), AT_HALF, false);
    expect(g.offenders.map((o) => [o.key, o.kinds])).toEqual(['top', 'right', 'bottom', 'left'].map((s) => [`hover:${HOVER_NODE.id}:${s}`, ['floor']]));
    const ringed = blank();
    outline(ringed, MERGED4, {}, 33, 62);
    expect(gradeOverlayRings(measureOverlayRings(ringed, facts({ nodes: [HOVER_NODE] }), { hover: HOVER_NODE.id }), AT_HALF, false).offenders).toEqual([]);
  });

  it('reads a hover ring that fills the cell edge pixel from one px further out, where the floor is', () => {
    // Below zoom 1 the chassis inset is about one device px, and the ring can reach the pixel the
    // cell edge falls in (32 and 63 here). Those lines start on ring ink, so they're read again
    // from one px outside the cell.
    const img = blank();
    outline(img, [HOVER_INK, HOVER_INK, HOVER_INK, HOVER_INK, HOVER_INK], {}, 32, 63);
    const rows = measureOverlayRings(img, facts({ nodes: [HOVER_NODE] }), { hover: HOVER_NODE.id });
    const hover = rows.find((r) => r.subject === 'hover') as OverlaySidesRow;
    for (const side of ['top', 'right', 'bottom', 'left'] as const) expect(hover.sides[side], side).toMatchObject({ measured: true, core: 5, gaps: 0 });
    expect(gradeOverlayRings(rows, AT_HALF, false).offenders).toEqual([]);
  });

  it('leaves out a side whose straight part a docked belt plug covers, and grades the other three', () => {
    // An In port on the east edge, with a belt docked to it: its plug covers the side's straight part.
    const port = { index: 0, cell_x: 1, cell_y: 1, side: 1, role: 0 };
    const node: CaptureNode = { ...HOVER_NODE, ports: [port] };
    const belt: CaptureBelt = { id: 8, tiles: [straight(2, 1), straight(3, 1)], docks: [{ end: 'Head', node: node.id, port: 0 }], collars: [] };
    const img = blank();
    outline(img, MERGED4, {}, 33, 62);
    const rows = measureOverlayRings(img, facts({ nodes: [node], belts: [belt] }), { hover: node.id });
    const hover = rows.find((r) => r.subject === 'hover') as OverlaySidesRow;
    expect(hover.sides.right).toMatchObject({ measured: false, covered: true });
    expect(hover.sides.left).toMatchObject({ measured: true, core: 4 });
    expect(gradeOverlayRings(rows, AA_OFF_AT_1, false).offenders).toEqual([]);
  });
});

/** The 2x2 NODE's selection outline: build-accent band 1 to 3 px outside the chassis band's outer edge, pixels 33, 34 and 93, 94. */
function selection(img: DecodedImage, override: Partial<Record<SideName, number[]>> = {}): void {
  outline(img, SOLID3);
  outline(img, [BUILD, BUILD], override, 33, 94);
}

describe('overlay rings: the selection outline', () => {
  it('passes four build-accent sides of equal core over a grey chassis, and fails a side with a 1 px fringe at boot zoom', () => {
    const img = blank();
    selection(img);
    const rows = measureOverlayRings(img, facts(), { select: NODE.id });
    const sel = rows.find((r) => r.subject === 'selection') as OverlaySidesRow;
    for (const side of ['top', 'right', 'bottom', 'left'] as const) expect(sel.sides[side], side).toMatchObject({ measured: true, core: 2, fringe: 0 });
    const graded = (r: typeof rows) => r.filter((x) => x.subject === 'selection');
    expect(gradeOverlayRings(graded(rows), BOOT_OFF, false).offenders).toEqual([]);

    const fringed = blank();
    selection(fringed, { right: [blend(BUILD, 0.5), BUILD, BUILD] });
    // The override paints from the outer pixel inward: the right side reads 94 at half coverage, then 93 and 92.
    const fr = measureOverlayRings(fringed, facts(), { select: NODE.id });
    const g = gradeOverlayRings(graded(fr), BOOT_OFF, false);
    expect(g.offenders.map((o) => [o.key, o.unmeasured])).toEqual([[`selection:${NODE.id}:right`, false]]);
    expect(g.explain).toMatch(/fringe/);
  });

  it('reads a missing selection as a core of 0, a measured offender, not as an unmeasured side', () => {
    const img = blank();
    outline(img, SOLID3);
    const rows = measureOverlayRings(img, facts(), { select: NODE.id }).filter((r) => r.subject === 'selection');
    const g = gradeOverlayRings(rows, AA_OFF_AT_1, false);
    expect(g.offenders).toHaveLength(4);
    expect(g.offenders.every((o) => !o.unmeasured)).toBe(true);
  });

  it('at zoom 0.5, where sides are not held equal, still fails a missing selection, and one missing on part of a side, as a gap', () => {
    const missing = blank();
    outline(missing, SOLID3);
    const none = gradeOverlayRings(measureOverlayRings(missing, facts(), { select: NODE.id }).filter((r) => r.subject === 'selection'), AT_HALF, false);
    expect(none.offenders.map((o) => [o.key, o.kinds])).toEqual(['top', 'right', 'bottom', 'left'].map((s) => [`selection:${NODE.id}:${s}`, ['gap']]));

    // The right side's outline painted over the floor again on rows 60 to 69 of its straight part.
    const broken = blank();
    selection(broken);
    fillRect(broken, 93, 60, 94, 69, FLOOR);
    const part = gradeOverlayRings(measureOverlayRings(broken, facts(), { select: NODE.id }).filter((r) => r.subject === 'selection'), AT_HALF, false);
    expect(part.offenders.map((o) => [o.key, o.kinds])).toEqual([[`selection:${NODE.id}:right`, ['gap']]]);

    // A fringe is held only at zoom 1 and the boot zooms, so the clean and the fringed outline pass here.
    const fringed = blank();
    selection(fringed, { right: [blend(BUILD, 0.5), BUILD, BUILD] });
    expect(gradeOverlayRings(measureOverlayRings(fringed, facts(), { select: NODE.id }).filter((r) => r.subject === 'selection'), AT_HALF, false).offenders).toEqual([]);
  });
});

/**
 * The 2x2 NODE's rotate handle: centre (100, 28), a disc r 7 in the panel ramp, the ring at r 7 in the build accent,
 * 1.5 px wide as drawn at zoom 1. A ring 1 px wide centred on a pixel corner holds no pixel centre on the exact diagonal
 * rays, which is why curved strokes have a 1.5 device px floor.
 */
function rotateRing(img: DecodedImage, opts: { ringInk?: (deg: number) => number | null; half?: number } = {}): void {
  const cx = 100;
  const cy = 28;
  const half = opts.half ?? 0.75;
  for (let y = cy - 12; y <= cy + 12; y++) {
    for (let x = cx - 12; x <= cx + 12; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const deg = ((Math.atan2(y + 0.5 - cy, x + 0.5 - cx) * 180) / Math.PI + 360) % 360;
      if (d < 7 - half) paint(img, x, y, DISC);
      else if (d <= 7 + half) {
        const ink = opts.ringInk ? opts.ringInk(deg) : BUILD;
        paint(img, x, y, ink ?? DISC);
      }
    }
  }
}

describe('overlay rings: the rotate handle ring', () => {
  const rotateOf = (rows: ReturnType<typeof measureOverlayRings>) => rows.filter((r): r is RotateRingRow => r.subject === 'rotate');

  it('passes a continuous ring as wide as the shipped 1.5 px stroke', () => {
    const img = blank();
    rotateRing(img);
    const rows = rotateOf(measureOverlayRings(img, facts(), { select: NODE.id }));
    expect(rows).toHaveLength(1);
    expect(rows[0].ring).toMatchObject({ measured: true, gaps: 0 });
    if (!rows[0].ring.measured) throw new Error('not measured');
    expect(rows[0].ring.minCore).toBeGreaterThanOrEqual(1);
    expect(gradeOverlayRings(rows, AT_HALF, false).offenders).toEqual([]);
  });

  it('fails a ring with a 30 degree gap, on its gaps', () => {
    const img = blank();
    rotateRing(img, { ringInk: (deg) => (deg >= 80 && deg <= 110 ? null : BUILD) });
    const rows = rotateOf(measureOverlayRings(img, facts(), { select: NODE.id }));
    const g = gradeOverlayRings(rows, AT_HALF, false);
    expect(g.offenders).toEqual([expect.objectContaining({ key: `rotate:${NODE.id}`, unmeasured: false })]);
    expect(g.explain).toMatch(/gap/);
  });

  it('fails a ring whose radial core is 0 at some angle, on the one-pixel floor', () => {
    const img = blank();
    rotateRing(img, { ringInk: (deg) => (deg >= 80 && deg <= 110 ? blend(BUILD, 0.5) : BUILD) });
    const rows = rotateOf(measureOverlayRings(img, facts(), { select: NODE.id }));
    expect(rows[0].ring).toMatchObject({ measured: true, gaps: 0, minCore: 0 });
    const g = gradeOverlayRings(rows, AT_HALF, false);
    expect(g.offenders.map((o) => o.key)).toEqual([`rotate:${NODE.id}`]);
    expect(g.explain).toMatch(/core/);
  });
});

const AA_ON_HALF: CaptureCell = { dpr: 1, aa: 'shipped', zoom: 0.5 };

/** A faulted 2x2 on cells (1,1) to (2,2): its alert ring 2 to 4 px outside the box, pixels 28, 29 and 98, 99. */
const FAULT_NODE: CaptureNode = { ...NODE, id: 3, state: state_tag.FAULTED };

function alertRing(img: DecodedImage, opts: { alpha?: number; gapBottom?: [number, number] } = {}): void {
  const ink = blend(FAULT, opts.alpha ?? 0.8);
  const chassis = chassisInk(state_tag.FAULTED, LOCKED_SKIN);
  outline(img, [chassis, chassis, chassis]);
  for (let a = 28; a <= 99; a++) {
    for (const k of [28, 29]) {
      paint(img, k, a, ink);
      paint(img, a, k, ink);
    }
    for (const k of [98, 99]) {
      paint(img, k, a, ink);
      if (opts.gapBottom === undefined || a < opts.gapBottom[0] || a > opts.gapBottom[1]) paint(img, a, k, ink);
    }
  }
}

describe('alert ring: four equal sides, continuous, at least one device pixel wide', () => {
  it('passes four equal fault-accent sides at alpha 0.8 over the floor', () => {
    const img = blank();
    alertRing(img);
    const row = measureAlertRing(img, facts({ nodes: [FAULT_NODE] }), FAULT_NODE);
    for (const side of ['top', 'right', 'bottom', 'left'] as const) expect(row.sides[side], side).toMatchObject({ measured: true, core: 2, gaps: 0 });
    expect(row.alpha).toBeCloseTo(0.8, 1);
    expect(gradeAlertRing([row], AA_OFF_AT_1, false).offenders).toEqual([]);
    expect(gradeAlertRing([row], AT_HALF, false).offenders).toEqual([]);
  });

  it('fails a side missing a 3 px stretch, on continuity', () => {
    const img = blank();
    alertRing(img, { gapBottom: [60, 62] });
    const row = measureAlertRing(img, facts({ nodes: [FAULT_NODE] }), FAULT_NODE);
    expect(row.sides.bottom).toMatchObject({ measured: true, gaps: 3 });
    const g = gradeAlertRing([row], AT_HALF, false);
    expect(g.offenders).toEqual([expect.objectContaining({ key: `${FAULT_NODE.id}:alert-bottom`, unmeasured: false })]);
    expect(g.explain).toMatch(/gap/);
  });

  it('reads an antialiased ring one device px wide through 8-bit blend rounding as on the floor, and a 0.9 px ring under it', () => {
    // The first live run read 0.997 here: the 0.8 blend lands a hair under 0.8 once it is rounded to 8 bits a channel.
    const oneRow = (t: number) => {
      const img = blank();
      const ink = blend(FAULT, 0.797 * t);
      for (let a = 28; a <= 99; a++) {
        paint(img, 29, a, ink);
        paint(img, a, 29, ink);
        paint(img, 98, a, ink);
        paint(img, a, 98, ink);
      }
      return measureAlertRing(img, facts({ nodes: [FAULT_NODE] }), FAULT_NODE);
    };
    expect(gradeAlertRing([oneRow(1)], AA_ON_HALF, true).offenders).toEqual([]);
    const thin = gradeAlertRing([oneRow(0.9)], AA_ON_HALF, true);
    expect(thin.offenders.map((o) => o.key)).toEqual(['top', 'right', 'bottom', 'left'].map((s) => `${FAULT_NODE.id}:alert-${s}`));
    expect(thin.explain).toMatch(/under 1/);
  });

  it('refuses a ring drawn far below its peak alpha rather than reading a thinner ring', () => {
    const img = blank();
    alertRing(img, { alpha: 0.25 });
    const row = measureAlertRing(img, facts({ nodes: [FAULT_NODE] }), FAULT_NODE);
    expect(Object.values(row.sides).every((s) => !s.measured)).toBe(true);
    expect(gradeAlertRing([row], AA_OFF_AT_1, false).offenders.every((o) => o.unmeasured)).toBe(true);
  });
});

describe('the ring properties: their pass, their cells and a cell with nothing to grade', () => {
  it('grades both from the rings pass, at 0.5, 0.75, 1, boot, 2, full-screen boot and 4 in every boot', () => {
    expect(capturePassFor('overlay-rings')).toBe('rings');
    expect(capturePassFor('alert-ring')).toBe('rings');
    for (const property of ['overlay-rings', 'alert-ring'] as const) {
      const cells = gradingCells(property);
      expect(cells).toHaveLength(7 * CAPTURE_BOOTS.length);
      expect(cells.some((c) => c.zoom === 0.25)).toBe(false);
    }
  });

  it('a capture with no rings targets has no ring subjects, so the board and items passes carry none', () => {
    const tile = measureTileProperties(blank(), facts());
    expect(tile.subjects['overlay-rings']).toEqual([]);
    expect(tile.subjects['alert-ring']).toEqual([]);
    expect(tile.measurements['overlay-rings']).toEqual([]);
    expect(tile.measurements['alert-ring']).toEqual([]);
  });

  it('no subjects: a rings cell with no hovered or selected machine fails overlay-rings, one with no faulted machine fails alert-ring', () => {
    const noOverlay = measureTileProperties(blank(), facts({ nodes: [FAULT_NODE] }), { fault: FAULT_NODE.id });
    expect(gradeCell('overlay-rings', AA_OFF_AT_1, [noOverlay]).offenders).toEqual([expect.objectContaining({ key: 'no-subjects', unmeasured: true })]);
    expect(noOverlay.subjects['alert-ring']).toEqual([`${FAULT_NODE.id}:alert`]);
    const noFault = measureTileProperties(blank(), facts(), { select: NODE.id });
    expect(gradeCell('alert-ring', AA_OFF_AT_1, [noFault]).offenders).toEqual([expect.objectContaining({ key: 'no-subjects', unmeasured: true })]);
    expect(noFault.subjects['overlay-rings']).toEqual([`selection:${NODE.id}`, `rotate:${NODE.id}`]);
  });

  it('grades one clean alert ring through gradeCell, and fails its gapped twin', () => {
    const img = blank();
    alertRing(img);
    const f = facts({ nodes: [FAULT_NODE] });
    expect(gradeCell('alert-ring', AT_HALF, [measureTileProperties(img, f, { fault: FAULT_NODE.id })]).offenders).toEqual([]);
    const gapped = blank();
    alertRing(gapped, { gapBottom: [60, 62] });
    expect(gradeCell('alert-ring', AT_HALF, [measureTileProperties(gapped, f, { fault: FAULT_NODE.id })]).offenders.map((o) => o.key)).toEqual([`${FAULT_NODE.id}:alert-bottom`]);
  });
});
