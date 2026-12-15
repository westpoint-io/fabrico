import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BELT_GEOM, CELL, HANDLE_OFFSET, INSET, NUB_PUSH, nubAnchor } from '../../shared/geometry';
import {
  CHASSIS_STROKE_U,
  MARKER_MAX_ACROSS,
  SIZE_TABLE,
  U_TO_PX,
  W,
  beltCapRadius,
  cableWidth,
  chassisBand,
  collarRingRadius,
  collarRingStroke,
  curvedW,
  faultCapRingRadius,
  faultCapRingStroke,
  plugStemWidth,
} from '../../src/render/sizeTable';
import { cameraSnapOffset } from '../../src/render/cameraSnap';
import { legCentre } from '../../src/render/glyphGeometry';
import { CHASSIS_INSET_U } from '../../src/render/layers/machineChassis';
import { alertRingBandPx } from '../../src/render/layers/machineState';
import { FRAMES, faultBlinkAlpha } from '../../src/render/faultBlink';
import { LOCKED_SKIN } from '../../src/render/synth/skins/locked';
import {
  NUB_ELECTRICAL_HALF,
  NUB_FAULT_CORE_R,
  NUB_FAULT_RING_R,
  NUB_R,
  NUB_STROKE,
  PORT_ROLE,
  beltEndCell,
  beltSeamPoint,
  dockPort,
} from '../../src/protocol/ports';
import type { BeltView, NodeView } from '../../src/protocol/decode';
import { DOT_SIZE, itemDotGrow, snapToDevicePixel } from '../../src/render/layers/items';
import { railBandAt, straightTickCommands, treadBandAt } from '../../src/render/synth/beltGeometry';
import { isDotInk, type DecodedImage } from './canvasDots';
import type { CaptureBelt, CaptureFacts, CaptureNode, CapturePort, CaptureRect } from './captureFacts';
import { isBootZoom, machinesDrawnAsVectors, ringSidesPromisedAt, treadDrawnAsDash, zoomId, type CaptureCell, type PropertyId } from './captureMatrix';

// boardMeasure.ts - pure measuring and grading over a decoded board capture.
//
// WHAT IT MEASURES. The width of each side of each machine's outline, in device pixels, the way
// the eye reads it. Every number comes from the capture's pixels; the model and the renderer's
// constants only say WHERE to look (which footprint, where the chassis band sits inside it,
// where the port nubs are), never what width to expect. The graded property is that the four
// sides of one machine read the same, which no constant can make true by agreeing with itself.
//
// ONE METRIC WITH ANTIALIASING ON AND OFF: COVERAGE. Each sample line crosses one side of the
// chassis band. On it the floor is the colour at each end of the line, and the ink is the pixel
// farthest from the floor. A pixel's coverage is how far it sits from the floor towards the ink,
// `clamp(dot(p - floor, ink - floor) / |ink - floor|^2, 0, 1)`. A side reports its CORE (pixels
// with coverage of at least `CORE_MIN`), its FRINGE (at least `FRINGE_MIN` and below `CORE_MIN`)
// and its EFFECTIVE width (the sum of coverage). With antialiasing off a pixel is floor or ink,
// so the core is the plain pixel count and the fringe is 0; with it on, the fringe is the grey
// row a crisp outline must not have. Reading the ink per line copes with every chassis colour
// (idle, working, faulted, backed up) without a palette table.
//
// WHAT IT REFUSES TO GUESS. A line is skipped, and counted, when anything other than one stroke on
// one floor is on it: the line runs off the capture or crosses a mask, the floor differs at its two
// ends, no stroke stands out from the floor, the line's ends are lighter than its stroke (every
// chassis ink is lighter than the board floor, so ink at both ends would otherwise read the dark
// gap between them as the stroke), a pixel of another colour touches the stroke, or other ink sits
// on the line beside it. A shape that touches the stroke and reaches past the end of the line
// shows up as ink at that end, so the floor check refuses it. A side left with no line
// reports `measured: false` with the reasons, and the grade counts that side as an offender. It
// never reads as a width, so a missing outline can't compare equal to anything.

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

/** Coverage at or above this is core: the pixel reads as the stroke itself. */
export const CORE_MIN = 0.75;
/** Coverage at or above this (and below `CORE_MIN`) is fringe: a grey edge pixel. */
export const FRINGE_MIN = 0.1;
/** With antialiasing on, a machine's four effective widths may differ by at most this, in device px. */
export const AA_ON_TOLERANCE = 0.25;
/** The ink must stand this far from the floor (RGB distance) for the line to hold a stroke. */
export const MIN_CONTRAST = 48;
/**
 * The floor at the two ends of a line may differ by at most this (RGB distance). The board's grid
 * lines can sit at a line's end: the major line (0x3b4250) is 63 from the floor (0x1b1f27) and the
 * minor line (0x2a2f3a) 29, while every ink colour is more than 150 away.
 */
export const FLOOR_AGREE = 80;
/** A stroke pixel may sit at most this far off the floor-to-ink blend (RGB distance). */
export const OFF_BLEND_MAX = 36;
/** Sample lines taken per side, at most. A short side takes the lines it has room for. */
export const LINES_PER_SIDE = 9;

// ---------------------------------------------------------------------------
// Colour and coverage
// ---------------------------------------------------------------------------

export type Rgb = readonly [number, number, number];

function sub(a: Rgb, b: Rgb): Rgb {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Rgb, b: Rgb): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Rec. 601 luma, enough to say which of two colours is lighter. */
function lightness(c: Rgb): number {
  return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
}

function dist(a: Rgb, b: Rgb): number {
  return Math.sqrt(dot(sub(a, b), sub(a, b)));
}

/** How far `pixel` sits from `floor` towards `ink`, clamped to [0, 1]. 0 when the two are the same colour. */
export function coverageOf(pixel: Rgb, floor: Rgb, ink: Rgb): number {
  const d = sub(ink, floor);
  const len2 = dot(d, d);
  if (len2 === 0) return 0;
  return Math.min(1, Math.max(0, dot(sub(pixel, floor), d) / len2));
}

/** The RGB colour of image pixel (x, y). The caller keeps (x, y) inside the image. */
export function pixelAt(image: DecodedImage, x: number, y: number): Rgb {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

// ---------------------------------------------------------------------------
// One sample line
// ---------------------------------------------------------------------------

/** Why `readSampleLine` refuses a line whose two ends aren't the same floor. */
const FLOOR_DIFFERS = 'the floor differs at the two ends of the line';

export type LineReading =
  | { ok: true; core: number; fringe: number; effective: number }
  | { ok: false; reason: string };

/**
 * Read one stroke off one sample line. `pixels` run across the stroke from outside the machine to
 * inside it, with floor at both ends. See the file header for what makes a line unreadable.
 */
export function readSampleLine(pixels: readonly Rgb[]): LineReading {
  const n = pixels.length;
  if (n < 3) return { ok: false, reason: 'the line is shorter than 3 px' };
  const floorOut = pixels[0];
  const floorIn = pixels[n - 1];
  if (dist(floorOut, floorIn) > FLOOR_AGREE) return { ok: false, reason: FLOOR_DIFFERS };
  let peak = 1;
  for (let k = 2; k < n - 1; k++) if (dist(pixels[k], floorOut) > dist(pixels[peak], floorOut)) peak = k;
  const ink = pixels[peak];
  if (dist(ink, floorOut) < MIN_CONTRAST) return { ok: false, reason: 'no stroke stands out from the floor' };
  if (lightness(ink) <= lightness(floorOut)) return { ok: false, reason: "the line's ends are lighter than its stroke" };
  const floorFor = (k: number): Rgb => (k <= peak ? floorOut : floorIn);
  const cov = pixels.map((p, k) => coverageOf(p, floorFor(k), ink));
  let start = peak;
  while (start - 1 >= 0 && cov[start - 1] >= FRINGE_MIN) start--;
  let end = peak;
  while (end + 1 <= n - 1 && cov[end + 1] >= FRINGE_MIN) end++;
  for (let k = start; k <= end; k++) {
    const f = floorFor(k);
    const blend: Rgb = [
      f[0] + (ink[0] - f[0]) * cov[k],
      f[1] + (ink[1] - f[1]) * cov[k],
      f[2] + (ink[2] - f[2]) * cov[k],
    ];
    if (dist(pixels[k], blend) > OFF_BLEND_MAX) return { ok: false, reason: 'a pixel of another colour touches the stroke' };
  }
  for (let k = 0; k < n; k++) {
    if ((k < start || k > end) && cov[k] >= FRINGE_MIN) return { ok: false, reason: 'other ink sits on the line beside the stroke' };
  }
  let core = 0;
  let fringe = 0;
  let effective = 0;
  for (let k = start; k <= end; k++) {
    if (cov[k] >= CORE_MIN) core++;
    else fringe++;
    effective += cov[k];
  }
  return { ok: true, core, fringe, effective };
}

// ---------------------------------------------------------------------------
// Where the outline sits, in device pixels
// ---------------------------------------------------------------------------

/** World px to device px: `(world x scale + pan + canvas client origin) x dpr`, per axis. */
export function worldToDevice(facts: CaptureFacts, wx: number, wy: number): { x: number; y: number } {
  // The renderer draws the layers under a container that puts the camera pan on a whole device
  // pixel each frame, so a world point lands where that snapped pan puts it, not where the exact
  // pan would. The same function the renderer calls gives the same offset here.
  const o = cameraSnapOffset(facts.camera.x, facts.camera.y, facts.camera.scale, facts.dpr);
  return {
    x: ((wx + o.x) * facts.camera.scale + facts.camera.x + facts.clientRect.left) * facts.dpr,
    y: ((wy + o.y) * facts.camera.scale + facts.camera.y + facts.clientRect.top) * facts.dpr,
  };
}

export type SideName = 'top' | 'right' | 'bottom' | 'left';
export const SIDES: readonly SideName[] = ['top', 'right', 'bottom', 'left'];

/** One straight stroke to read across, in device px: an outline side or a glyph leg. */
export interface StrokeBand {
  /** The axis a sample line runs along: `x` for a vertical stroke, `y` for a horizontal one. */
  across: 'x' | 'y';
  /** The band's outer and inner edges on the `across` axis, in device px. */
  outer: number;
  inner: number;
  /** Device pixel rows (vertical stroke) or columns (horizontal stroke) a sample line may take, in order. */
  lines: number[];
  /** Why the stroke has no line, when `lines` is empty. */
  noLines?: string;
}

/** One side of a chassis band, in device px. */
export interface SideBand extends StrokeBand {
  side: SideName;
}

export interface OutlineBand {
  nodeId: number;
  kind: number;
  sides: SideBand[];
}

/**
 * The chassis band's outer and inner edges, in world px inside each footprint edge, as the
 * renderer draws them at device quantum `q` (2 and 5 at quantum 1). Read from the size table's
 * `chassisBand`, so the sample lines sit on the stroke the renderer drew.
 */
export function chassisBandInsetsPx(q: number): { outer: number; inner: number } {
  const band = chassisBand(q);
  const qq = q > 0 && Number.isFinite(q) ? q : 1;
  return { outer: band.outer / qq, inner: band.inner / qq };
}

/** The chassis outline's width in device px at quantum `q`: the size table's `W` for its stroke. */
export function chassisOutlineW(q: number): number {
  return W(CHASSIS_STROKE_U * U_TO_PX, q);
}

/**
 * How far a port nub reaches ALONG the side it sits on, either way from its anchor, in world px:
 * the widest of the plain disc, the fault ring with its stroke, and the electrical terminal.
 */
export const NUB_ALONG_REACH_PX = Math.max(NUB_R, NUB_FAULT_RING_R + NUB_STROKE / 2, NUB_ELECTRICAL_HALF);

/** The side index the scene's ports use: N=0, E=1, S=2, W=3. */
const SIDE_INDEX: Record<SideName, number> = { top: 0, right: 1, bottom: 2, left: 3 };

/**
 * The outline band of one machine, from its footprint cells and the chassis inset. Sample lines
 * stay one device pixel clear of the two perpendicular sides' strokes (the corners) and of each
 * port nub's reach along that side.
 */
export function outlineBandFor(facts: CaptureFacts, node: CaptureNode): OutlineBand {
  const xs = node.cells.map(([x]) => x);
  const ys = node.cells.map(([, y]) => y);
  const minX = Math.min(...xs) * CELL;
  const maxX = (Math.max(...xs) + 1) * CELL;
  const minY = Math.min(...ys) * CELL;
  const maxY = (Math.max(...ys) + 1) * CELL;
  const inset = chassisBandInsetsPx(facts.camera.scale * facts.dpr);
  const dev = (wx: number, wy: number) => worldToDevice(facts, wx, wy);
  const sides: SideBand[] = [];
  for (const side of SIDES) {
    const across: 'x' | 'y' = side === 'left' || side === 'right' ? 'x' : 'y';
    // The edge's world coordinate on the across axis, and which way is inward.
    const edge = side === 'left' ? minX : side === 'right' ? maxX : side === 'top' ? minY : maxY;
    const inward = side === 'left' || side === 'top' ? 1 : -1;
    const pick = (p: { x: number; y: number }) => (across === 'x' ? p.x : p.y);
    const at = (w: number) => (across === 'x' ? dev(w, 0) : dev(0, w));
    const outer = pick(at(edge + inward * inset.outer));
    const inner = pick(at(edge + inward * inset.inner));
    // The along axis: from one perpendicular stroke's inner edge to the other's.
    const lo = across === 'x' ? minY : minX;
    const hi = across === 'x' ? maxY : maxX;
    const alongDev = (w: number) => (across === 'x' ? dev(0, w).y : dev(w, 0).x);
    const firstPx = Math.ceil(alongDev(lo + inset.inner)) + 1;
    const lastPx = Math.floor(alongDev(hi - inset.inner)) - 2;
    // Port nubs on this side: keep each pixel row or column one device px clear of their reach.
    const blocked = node.ports
      .filter((p) => p.side === SIDE_INDEX[side])
      .map((p) => {
        const a = nubAnchor(p.cell_x, p.cell_y, p.side);
        const centre = across === 'x' ? a.y : a.x;
        return [alongDev(centre - NUB_ALONG_REACH_PX) - 1, alongDev(centre + NUB_ALONG_REACH_PX) + 1] as const;
      });
    const candidates: number[] = [];
    for (let px = firstPx; px <= lastPx; px++) {
      if (!blocked.some(([b0, b1]) => px + 1 > b0 && px < b1)) candidates.push(px);
    }
    const lines = spread(candidates, LINES_PER_SIDE);
    sides.push({
      side,
      across,
      outer,
      inner,
      lines,
      ...(lines.length === 0 ? { noLines: 'the side has no room for a sample line clear of its corners and port nubs' } : {}),
    });
  }
  return { nodeId: node.id, kind: node.kind, sides };
}

/** Up to `count` entries of `xs`, evenly spread and including both ends. */
function spread(xs: readonly number[], count: number): number[] {
  if (xs.length <= count) return [...xs];
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(xs[Math.round((i * (xs.length - 1)) / (count - 1))]);
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------
// Masks
// ---------------------------------------------------------------------------

/** A rectangle in device px, `[x0, x1)` by `[y0, y1)`: no sample line may cross it. */
export interface MaskRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** What the mask covers, for the skip reason. */
  what: string;
}

/** A CSS-px client rectangle as a device-px mask. */
export function cssRectMask(facts: CaptureFacts, r: CaptureRect, what: string): MaskRect {
  return { x0: r.left * facts.dpr, y0: r.top * facts.dpr, x1: (r.left + r.width) * facts.dpr, y1: (r.top + r.height) * facts.dpr, what };
}

/**
 * Every chrome rectangle over the board, in CSS px: the panels and the overlays (the status strip
 * below the toolbar). A subject is measured only in a tile where its sampling area misses all of
 * them, so one under the strip in this tile is left for a tile where it is whole.
 */
function chromeRects(facts: CaptureFacts): CaptureRect[] {
  return [...facts.panels, ...(facts.overlays ?? [])];
}

/** How far past a drawn shape a mask reaches, in device px, so its edge pixels are covered too. */
export const MASK_CLEARANCE_PX = 1;

/**
 * The radius an alert ring is masked to, in world px. The overlay draws the ring at radius 8 with
 * a 2 px stroke and doesn't export either number, so the mask takes half a cell, which holds the
 * ring with room to spare.
 */
export const ALERT_RING_MASK_R = CELL / 2;

/** A world-px box as a device-px mask, `clearance` device px wider on every side. */
function worldBoxMask(facts: CaptureFacts, x0: number, y0: number, x1: number, y1: number, what: string, clearance: number): MaskRect {
  const a = worldToDevice(facts, x0, y0);
  const b = worldToDevice(facts, x1, y1);
  return { x0: Math.min(a.x, b.x) - clearance, y0: Math.min(a.y, b.y) - clearance, x1: Math.max(a.x, b.x) + clearance, y1: Math.max(a.y, b.y) + clearance, what };
}

/** Each label node's box as drawn, as a device-px mask one device px wider. */
function labelMasks(facts: CaptureFacts): MaskRect[] {
  const out: MaskRect[] = [];
  // A label's box is drawn on the chassis inset with a detail-weight border that never drops under
  // one screen px (`labelStrokeWidth` in the machine layer), so its ink starts that far inside the
  // label's cells. The mask covers the box as drawn, one device px wider, so a machine's sample line
  // can still read the floor between its own outline and a label in the next cell.
  const labelStroke = Math.max(LOCKED_SKIN.strokeDetail * U_TO_PX, 1 / facts.camera.scale);
  const labelInset = CHASSIS_INSET_U * U_TO_PX - labelStroke / 2;
  for (const n of facts.nodes) {
    if (!n.isLabel || n.cells.length === 0) continue;
    const xs = n.cells.map(([x]) => x);
    const ys = n.cells.map(([, y]) => y);
    out.push(
      worldBoxMask(
        facts,
        Math.min(...xs) * CELL + labelInset,
        Math.min(...ys) * CELL + labelInset,
        (Math.max(...xs) + 1) * CELL - labelInset,
        (Math.max(...ys) + 1) * CELL - labelInset,
        'a label',
        MASK_CLEARANCE_PX,
      ),
    );
  }
  return out;
}

/** Each resting cable segment, as wide as its stroke, as a device-px mask one device px wider. */
function cableMasks(facts: CaptureFacts): MaskRect[] {
  const out: MaskRect[] = [];
  // A cable is drawn the size table's cable width: its 2 world px scaled with the board in whole
  // device px, at least one CSS px, at most the chassis outline.
  const q = deviceScale(facts);
  const halfCable = cableWidth(q, facts.dpr) / q / 2;
  for (const line of facts.cables) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      out.push(
        worldBoxMask(facts, Math.min(a.x, b.x) - halfCable, Math.min(a.y, b.y) - halfCable, Math.max(a.x, b.x) + halfCable, Math.max(a.y, b.y) + halfCable, 'a cable', MASK_CLEARANCE_PX),
      );
    }
  }
  return out;
}

/**
 * Every mask a capture carries, in device px: the chrome panels and the label words over the
 * board; each label node's footprint (a label has a box, not a chassis); each cable segment, as
 * wide as its stroke; each item dot's box; and each alert ring. A sample line that crosses any of
 * them is skipped.
 */
export function captureMasks(facts: CaptureFacts): MaskRect[] {
  const out: MaskRect[] = [];
  for (const p of facts.panels) out.push(cssRectMask(facts, p, 'a chrome panel'));
  for (const o of facts.overlays ?? []) out.push(cssRectMask(facts, o, 'the status strip'));
  for (const w of facts.labelWords) out.push(cssRectMask(facts, w, 'label words'));
  out.push(...labelMasks(facts), ...cableMasks(facts));
  // Below zoom 1 the item layer grows each dot in world px so it keeps its on-screen size.
  const dot = (DOT_SIZE * itemDotGrow(facts.camera.scale)) / 2;
  for (const d of facts.itemDots) {
    out.push(worldBoxMask(facts, d.x - dot, d.y - dot, d.x + dot, d.y + dot, 'an item dot', MASK_CLEARANCE_PX));
  }
  out.push(...alertRingMasks(facts));
  return out;
}

/** Each alert ring around a faulted machine, as a device-px mask. */
function alertRingMasks(facts: CaptureFacts): MaskRect[] {
  return facts.alertRings.map((r) =>
    worldBoxMask(facts, r.x - ALERT_RING_MASK_R, r.y - ALERT_RING_MASK_R, r.x + ALERT_RING_MASK_R, r.y + ALERT_RING_MASK_R, 'an alert ring', MASK_CLEARANCE_PX),
  );
}

// ---------------------------------------------------------------------------
// Measuring a machine's outline
// ---------------------------------------------------------------------------

export type SideResult =
  | { measured: true; core: number; fringe: number; effective: number; lines: number; skipped: number }
  | { measured: false; reason: string };

export interface MachineOutline {
  nodeId: number;
  kind: number;
  /** Device px per world px when the capture was taken: the camera scale times the pixel ratio. */
  quantum: number;
  sides: Record<SideName, SideResult>;
}

/** The margin past each band edge a sample line reads, in device px: room for a fringe pixel and the floor beyond it. */
export function sampleMargin(facts: CaptureFacts): number {
  return Math.max(2, Math.round(2 * facts.camera.scale * facts.dpr));
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Measure every side of one outline band: read each sample line across the band (outside to
 * inside, `margin` device px past each edge) and take the median core, fringe and effective
 * width of the lines that read.
 */
export function measureOutlineSides(
  image: DecodedImage,
  band: OutlineBand,
  masks: readonly MaskRect[],
  margin = 2,
): Record<SideName, SideResult> {
  const out = {} as Record<SideName, SideResult>;
  for (const sb of band.sides) out[sb.side] = measureBand(image, sb, masks, margin);
  return out;
}

/**
 * Read one straight stroke: each sample line runs across the band from its outer edge to its inner
 * edge, `margin` device px past each, and the stroke reports the median core, fringe and effective
 * width of the lines that read. A stroke with no readable line is `measured: false` with the reasons.
 */
export function measureBand(image: DecodedImage, sb: StrokeBand, masks: readonly MaskRect[], margin = 2): SideResult {
  if (sb.lines.length === 0) return { measured: false, reason: sb.noLines ?? 'no sample line' };
  // Pixels whose centres lie inside the band, then `margin` more on each side.
  const lo = Math.min(sb.outer, sb.inner);
  const hi = Math.max(sb.outer, sb.inner);
  const first = Math.ceil(lo - 0.5) - margin;
  const last = Math.floor(hi - 0.5) + margin;
  const outsideFirst = sb.outer < sb.inner;
  const readings: { core: number; fringe: number; effective: number }[] = [];
  const skips = new Map<string, number>();
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1);
  for (const line of sb.lines) {
    const xy = (k: number) => (sb.across === 'x' ? { x: k, y: line } : { x: line, y: k });
    const a = xy(first);
    const b = xy(last);
    if (Math.min(a.x, a.y) < 0 || b.x >= image.width || b.y >= image.height) {
      skip('the line runs off the capture');
      continue;
    }
    const hit = maskHit(masks, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
    if (hit !== undefined) {
      skip(`the line crosses ${hit.what}`);
      continue;
    }
    const pixels: Rgb[] = [];
    for (let k = first; k <= last; k++) {
      const p = xy(k);
      pixels.push(pixelAt(image, p.x, p.y));
    }
    if (!outsideFirst) pixels.reverse();
    const r = readSampleLine(pixels);
    if (r.ok) readings.push(r);
    else skip(r.reason);
  }
  const skipped = sb.lines.length - readings.length;
  if (readings.length === 0) return { measured: false, reason: `all ${sb.lines.length} sample lines skipped: ${skipText(skips)}` };
  return {
    measured: true,
    core: median(readings.map((r) => r.core)),
    fringe: median(readings.map((r) => r.fringe)),
    effective: median(readings.map((r) => r.effective)),
    lines: readings.length,
    skipped,
  };
}

/** The first mask that the pixel box `[x0, x1] x [y0, y1]` (inclusive pixel indices) touches. */
function maskHit(masks: readonly MaskRect[], x0: number, y0: number, x1: number, y1: number): MaskRect | undefined {
  return masks.find((m) => x1 + 1 > m.x0 && x0 < m.x1 && y1 + 1 > m.y0 && y0 < m.y1);
}

/** `3 x reason; 1 x other reason`, for a skip count map. */
function skipText(skips: ReadonlyMap<string, number>): string {
  return [...skips].map(([w, c]) => `${c} x ${w}`).join('; ');
}

// ---------------------------------------------------------------------------
// Tiles: where each machine is graded
// ---------------------------------------------------------------------------

/** A machine in the scene, as a tile's manifest entry lists it. */
export interface SceneMachine {
  nodeId: number;
  kind: number;
}

/** Every machine in the scene in node-id order. Label nodes have no chassis and are left out. */
export function sceneMachines(facts: CaptureFacts): SceneMachine[] {
  return facts.nodes
    .filter((n) => !n.isLabel && n.cells.length > 0)
    .sort((a, b) => a.id - b.id)
    .map((n) => ({ nodeId: n.id, kind: n.kind }));
}

/**
 * True when the whole outline of `node` can be read in this capture: its chassis band, widened by
 * the sample margin every line reads past it, lies on the canvas, inside the image, and outside
 * every chrome panel and overlay. A machine half off the canvas or partly under the toolbar is graded in a
 * later tile where it is whole, or not at all.
 */
export function outlineClearOfChrome(facts: CaptureFacts, node: CaptureNode, imageSize: { width: number; height: number }): boolean {
  const band = outlineBandFor(facts, node);
  const margin = sampleMargin(facts);
  const bound = (side: SideName) => band.sides.find((s) => s.side === side)?.outer ?? Number.NaN;
  const box = { x0: bound('left') - margin, y0: bound('top') - margin, x1: bound('right') + margin, y1: bound('bottom') + margin };
  if (![box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)) return false;
  const canvas = cssRectMask(facts, facts.clientRect, 'the canvas');
  const x0 = Math.max(0, canvas.x0);
  const y0 = Math.max(0, canvas.y0);
  const x1 = Math.min(imageSize.width, canvas.x1);
  const y1 = Math.min(imageSize.height, canvas.y1);
  if (box.x0 < x0 || box.y0 < y0 || box.x1 > x1 || box.y1 > y1) return false;
  return chromeRects(facts).every((p) => {
    const m = cssRectMask(facts, p, 'chrome');
    return box.x1 <= m.x0 || box.x0 >= m.x1 || box.y1 <= m.y0 || box.y0 >= m.y1;
  });
}

/** One tile as the grade reads it: the scene it saw and the outlines it measured. */
export interface TileOutlines {
  scene: readonly SceneMachine[];
  outlines: readonly MachineOutline[];
}

/**
 * Pick, for each machine in the scene, the outline from the FIRST tile that measured it (a tile
 * measures only the machines whose whole outline was clear there). A scene machine no tile
 * measured is returned in `neverClear`. Both lists are in node-id order. The scene is the union of
 * every tile's, so a machine one tile left out of its scene list still has to be graded.
 */
export function outlinesForCell(tiles: readonly TileOutlines[]): { outlines: MachineOutline[]; neverClear: SceneMachine[] } {
  const scene = new Map<number, SceneMachine>();
  for (const t of tiles) for (const m of t.scene) if (!scene.has(m.nodeId)) scene.set(m.nodeId, m);
  const outlines: MachineOutline[] = [];
  const neverClear: SceneMachine[] = [];
  for (const id of [...scene.keys()].sort((a, b) => a - b)) {
    let found: MachineOutline | undefined;
    for (const t of tiles) {
      found = t.outlines.find((o) => o.nodeId === id);
      if (found !== undefined) break;
    }
    if (found !== undefined) outlines.push(found);
    else neverClear.push(scene.get(id) as SceneMachine);
  }
  return { outlines, neverClear };
}

/**
 * The outlines of the machines whose whole outline is clear in this capture, in node-id order.
 * Machines that aren't clear are left out here and graded in another tile (`outlinesForCell`).
 */
export function measureTile(image: DecodedImage, facts: CaptureFacts): MachineOutline[] {
  const clear = new Set(
    facts.nodes.filter((n) => !n.isLabel && n.cells.length > 0 && outlineClearOfChrome(facts, n, image)).map((n) => n.id),
  );
  return measureCapture(image, facts).filter((m) => clear.has(m.nodeId));
}

/** Every machine's outline in one capture, in node-id order. Label nodes have no chassis and are left out. */
export function measureCapture(image: DecodedImage, facts: CaptureFacts): MachineOutline[] {
  const masks = captureMasks(facts);
  const margin = sampleMargin(facts);
  return facts.nodes
    .filter((n) => !n.isLabel && n.cells.length > 0)
    .sort((a, b) => a.id - b.id)
    .map((n) => {
      const band = outlineBandFor(facts, n);
      return { nodeId: n.id, kind: n.kind, quantum: facts.camera.scale * facts.dpr, sides: measureOutlineSides(image, band, masks, margin) };
    });
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

/**
 * One thing that broke the rule in a cell. `key` is stable across runs at one revision, so a
 * declared row can list exactly the offenders it explains: `<node id>:<side>` for a side,
 * `<node id>:never-clear` for a machine no tile held whole, `capture:no-machine` for a capture with
 * no machine in it. `unmeasured` is true when nothing was read (a side not measured, a machine never
 * clear of chrome, no machine at all) and false for a measured side that broke the rule. `kinds`
 * says which rules the subject broke (see `FailKind`), so a declared row can say which failures
 * it explains and a different failure on the same key still fails the cell.
 */
export interface Offender {
  key: string;
  unmeasured: boolean;
  kinds: FailKind[];
  text: string;
}

/**
 * Which rule a subject broke:
 *
 * - `unmeasured`: nothing was read (a side not measured, a machine never clear of chrome).
 * - `fringe`: a grey fringe beside a stroke.
 * - `width`: a core or effective width off the size table, or unlike the subject's other sides
 *   or legs, or a rail wider than the outline.
 * - `floor`: a stroke under one device px somewhere (a core under 1, or an effective width under
 *   1), with no gap.
 * - `gap`: a break in a ring, a dash or a tick: a line or ray with no ink on it.
 * - `hole`: a fault ring whose hole is filled on some ray.
 * - `blend`: lane pixels off the band colour, every one a blend of the band towards the rail ink
 *   that is still more band than rail.
 * - `colour`: lane pixels of any other colour (the board, pure rail ink, anything else).
 * - `seam`: a board-coloured column across a belt's lane.
 * - `size`: a cap or dot wider than its cell or the size table's width.
 * - `contrast`: a cap's centre too close to the band beside it.
 */
export type FailKind = 'unmeasured' | 'fringe' | 'width' | 'floor' | 'gap' | 'hole' | 'blend' | 'colour' | 'seam' | 'size' | 'contrast';

export interface Grade {
  offenders: Offender[];
  explain: string;
}

/**
 * The sides of one machine whose value differs from the rest: the most common value is the
 * reference (on a two-two split, the larger one), and every side that reads otherwise differs.
 */
function oddSides(values: readonly { side: SideName; v: number }[]): { side: SideName; v: number }[] {
  const counts = new Map<number, number>();
  for (const { v } of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const [ref] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return values.filter(({ v }) => v !== ref);
}

/**
 * Grade the outline-sides property for one cell. The rule follows `antialiased`, the `antialias`
 * attribute the capture's live WebGL context reported (`gradeCell` reads it off the tiles), never
 * the cell's label, so a build that turns antialiasing on is graded as antialiased. Without
 * antialiasing, the four median cores of each machine must be equal; a side whose core differs
 * from the others' is an offender. With it, the four effective widths must sit within
 * `AA_ON_TOLERANCE` of each other (a side more than half the tolerance from the median of the four
 * is an offender). Either way, at zoom 1 and at the two boot zooms (the 1600x1000 fit and the
 * full-screen fit) the fringe must also be 0 (STRK-01: "the same width with no grey fringe"; each
 * side with a fringe is an offender). A side that wasn't measured is an offender, so is a scene
 * machine no tile held whole (`neverClear`), and so is a capture with no machine in it. Offenders
 * come in node-id order, sides top, right, bottom, left, one per key.
 */
export function gradeOutlineSides(
  results: readonly MachineOutline[],
  cell: CaptureCell,
  antialiased: boolean,
  neverClear: readonly SceneMachine[] = [],
): Grade {
  const { add, list: offenderEntries } = offenderList();
  if (results.length === 0 && neverClear.length === 0) add('capture:no-machine', 'unmeasured', 'no machine was measured in this capture');
  const machines = [
    ...neverClear.map((m) => ({ nodeId: m.nodeId, never: m, outline: undefined as MachineOutline | undefined })),
    ...results.map((m) => ({ nodeId: m.nodeId, never: undefined as SceneMachine | undefined, outline: m })),
  ].sort((a, b) => a.nodeId - b.nodeId);
  for (const entry of machines) {
    if (entry.never !== undefined) {
      const m = entry.never;
      add(`${m.nodeId}:never-clear`, 'unmeasured', `machine ${m.nodeId} (kind ${m.kind}): never clear of chrome (no tile held its whole outline on the canvas)`);
      continue;
    }
    const m = entry.outline as MachineOutline;
    const who = `machine ${m.nodeId} (kind ${m.kind})`;
    const measured: { side: SideName; core: number; fringe: number; effective: number }[] = [];
    for (const side of SIDES) {
      const s = m.sides[side];
      if (!s.measured) add(`${m.nodeId}:${side}`, 'unmeasured', `${who} ${side}: not measured (${s.reason})`);
      else measured.push({ side, core: s.core, fringe: s.fringe, effective: s.effective });
    }
    if (measured.length < SIDES.length) continue;
    const list = (f: (s: (typeof measured)[number]) => number) => measured.map((s) => `${s.side} ${round3(f(s))}`).join(', ');
    // The size table's width. Four equal sides at the wrong width would read as a thinner or
    // heavier outline than every other machine at this zoom, so each side is also held to the
    // table's W at the quantum the capture was taken at: its core exactly with antialiasing as
    // shipped, its effective width within the same tolerance the spread rule uses with it on.
    const wantW = chassisOutlineW(m.quantum);
    for (const s of measured) {
      if (!antialiased && s.core !== wantW) {
        add(`${m.nodeId}:${s.side}`, 'width', `${who} ${s.side}: core ${s.core} off the table width ${wantW} at quantum ${round3(m.quantum)}`);
      } else if (antialiased && Math.abs(s.effective - wantW) > AA_ON_TOLERANCE + 1e-9) {
        add(`${m.nodeId}:${s.side}`, 'width', `${who} ${s.side}: effective width ${round3(s.effective)} off the table width ${wantW} at quantum ${round3(m.quantum)}`);
      }
    }
    if (!antialiased) {
      for (const { side, v } of oddSides(measured.map((s) => ({ side: s.side, v: s.core })))) {
        add(`${m.nodeId}:${side}`, 'width', `${who} ${side}: core ${v} against the other sides (${list((s) => s.core)})`);
      }
    } else {
      const eff = measured.map((s) => s.effective);
      const spread = Math.max(...eff) - Math.min(...eff);
      if (spread > AA_ON_TOLERANCE + 1e-9) {
        const mid = median(eff);
        for (const s of measured) {
          if (Math.abs(s.effective - mid) > AA_ON_TOLERANCE / 2) {
            add(`${m.nodeId}:${s.side}`, 'width', `${who} ${s.side}: effective widths spread ${round3(spread)} px, over ${AA_ON_TOLERANCE} (${list((x) => x.effective)})`);
          }
        }
      }
    }
    // STRK-01's "no grey fringe" half, with antialiasing on or off: a fringe off an unantialiased
    // context comes from somewhere else (a stretched canvas, an alpha-blended stroke, a filtered
    // texture), and the eye sees it all the same.
    if (cell.zoom === 1 || isBootZoom(cell.zoom)) {
      for (const s of measured) {
        if (s.fringe !== 0) add(`${m.nodeId}:${s.side}`, 'fringe', `${who} ${s.side}: grey fringe at zoom ${zoomId(cell.zoom)} (fringe ${list((x) => x.fringe)}; core ${list((x) => x.core)})`);
      }
    }
  }
  // Insertion order is node-id order already; within a machine put the sides back in SIDES order.
  const rank = (o: Offender) => {
    const [id, part] = o.key.split(':');
    return [id === 'capture' ? -1 : Number(id), (SIDES as readonly string[]).indexOf(part)];
  };
  const offenders = offenderEntries().sort((a, b) => {
    const [ia, sa] = rank(a);
    const [ib, sb] = rank(b);
    return ia - ib || sa - sb;
  });
  const head = `outline sides at ${cellLabel(cell)} (live antialias ${antialiased}): ${results.length + neverClear.length} machines, ${offenders.length} offenders`;
  return { offenders, explain: offenders.length === 0 ? head : `${head}\n  ${offenders.map((o) => o.text).join('\n  ')}` };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

// ===========================================================================
// Glyph legs, fault rings, belt dash, rail against outline, cap against cell (plan 107-07)
// ===========================================================================

/** One H or V segment of a glyph path, in the art's author units. `leg` counts every segment in file order. */
export interface GlyphSegment {
  leg: number;
  part: string;
  orient: 'H' | 'V';
  /** The fixed coordinate: y for an H segment, x for a V segment. */
  at: number;
  /** The segment's ends on the other axis, in drawing order. */
  from: number;
  to: number;
  strokeWidth: number;
}

export interface GlyphArt {
  viewBox: { x: number; y: number; w: number; h: number };
  segments: GlyphSegment[];
}

/** One leg of one Factory glyph as measured: which leg, where in the art, and its width. */
export interface GlyphLegRow {
  nodeId: number;
  leg: string;
  segment: string;
  width: SideResult;
  /** Device px per world px in the capture: the camera zoom times the screen's pixel ratio. */
  quantum: number;
  /** World px per author unit: the glyph box's drawn width over the art's viewBox width. */
  fitScale: number;
  /** The leg's authored stroke width, in author units. */
  strokeWidth: number;
}

export type RingResult =
  | { measured: true; rays: number; skipped: number; gaps: number; holeClosed: number; minCore: number; minEffective: number }
  | { measured: false; reason: string };

/** One bare fault port ring as measured, keyed by its machine and port index. */
export interface FaultRingRow {
  nodeId: number;
  port: number;
  ring: RingResult;
}

export type DashResult =
  | { measured: true; gaps: number; longestGapPx: number; readPx: number; core: number; effective: number }
  | { measured: false; reason: string };

/** One straight belt tile's dash (or low-zoom tick) as measured. */
export interface BeltDashRow {
  beltId: number;
  tile: number;
  cell: string;
  mode: 'dash' | 'tick';
  stroke: DashResult;
}

export type OutlineWidth = { measured: true; core: number; effective: number; sides: number } | { measured: false; reason: string };

/** One belt's rail width beside the median machine outline width in the same capture. */
export interface RailRow {
  beltId: number;
  rail: SideResult;
  outline: OutlineWidth;
  ratio: string;
}

export type CapResult = { measured: true; widthPx: number; offsetPx: number } | { measured: false; reason: string };

/**
 * A plug cap's centre colour against the band on the nearest straight tile of its belt, each as `0xrrggbb`, and
 * their RGB distance.
 */
export type CapBandResult = { read: true; centre: number; band: number; distance: number } | { read: false; reason: string };

/** One belt end mark (a plug cap on a machine port, or a junction collar) against one cell. */
export interface CapRow {
  beltId: number;
  n: number;
  end: 'Head' | 'Tail';
  mark: 'cap' | 'collar';
  cellPx: number;
  /**
   * The widest the size table lets this mark be, in device px: `ceil(max(native, MARKER_MAX_ACROSS)
   * x q) + 1`, native 12 for a cap, 14 for a fault-exit cap and 16 for a collar. Graded at
   * zooms 0.25, 0.5 and 0.75.
   */
  tablePx: number;
  cap: CapResult;
  /** A plug cap's contrast with the band beside it. A collar has none: its centre is a board-coloured disc by design. */
  band?: CapBandResult;
}

/** Every property's rows for one tile. */
export interface TileMeasurements {
  'outline-sides': MachineOutline[];
  'glyph-strokes': GlyphLegRow[];
  'fault-ring': FaultRingRow[];
  'belt-dash': BeltDashRow[];
  'rail-vs-outline': RailRow[];
  'cap-in-cell': CapRow[];
  'belt-band': BeltBandRow[];
  'dot-in-cell': DotRow[];
  'overlay-rings': OverlayRingRow[];
  'alert-ring': AlertRingRow[];
}

/**
 * One tile as the grade reads it: its scene, each property's subjects, what it measured, and the
 * live WebGL context's antialiasing attributes, which choose the rule each width is graded by.
 */
export interface TileRecord {
  scene: SceneMachine[];
  gl: CaptureFacts['gl'];
  subjects: Record<PropertyId, string[]>;
  measurements: TileMeasurements;
}


// ---------------------------------------------------------------------------
// Shared helpers for the five properties below
// ---------------------------------------------------------------------------

/** Device px per world px: the camera scale times the pixel ratio. */
function deviceScale(facts: CaptureFacts): number {
  return facts.camera.scale * facts.dpr;
}

/**
 * An offender list with one entry per key (texts and kinds merged), in the order keys were first
 * added. A key is unmeasured when any of its failures is `unmeasured`.
 */
function offenderList(): { add: (key: string, kind: FailKind, text: string) => void; list: () => Offender[] } {
  const byKey = new Map<string, Offender>();
  return {
    add: (key, kind, text) => {
      const had = byKey.get(key);
      const unmeasured = kind === 'unmeasured';
      byKey.set(
        key,
        had === undefined
          ? { key, unmeasured, kinds: [kind], text }
          : { key, unmeasured: had.unmeasured || unmeasured, kinds: had.kinds.includes(kind) ? had.kinds : [...had.kinds, kind], text: `${had.text}; ${text}` },
      );
    },
    list: () => [...byKey.values()],
  };
}

function gradeOf(head: string, offenders: Offender[], notes: readonly string[] = []): Grade {
  const lines = [...offenders.map((o) => o.text), ...notes];
  return { offenders, explain: lines.length === 0 ? head : `${head}\n  ${lines.join('\n  ')}` };
}

function cellLabel(cell: CaptureCell): string {
  return `dpr=${cell.dpr} aa=${cell.aa} zoom=${zoomId(cell.zoom)}`;
}

/**
 * The values that differ from the rest: the most common value is the reference (on a tie, the
 * larger one), and every value that reads otherwise is odd.
 */
function oddOnes<T extends { v: number }>(values: readonly T[]): { odd: T[]; ref: number } {
  const counts = new Map<number, number>();
  for (const { v } of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const [ref] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return { odd: values.filter(({ v }) => v !== ref), ref };
}

/** A device-px box, `[x0, x1)` by `[y0, y1)`. */
interface DeviceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** True when the device-px box lies on the canvas, inside the image and off every chrome panel and overlay. */
export function deviceBoxClear(facts: CaptureFacts, imageSize: { width: number; height: number }, box: DeviceBox): boolean {
  const canvas = cssRectMask(facts, facts.clientRect, 'the canvas');
  if (box.x0 < Math.max(0, canvas.x0) || box.y0 < Math.max(0, canvas.y0)) return false;
  if (box.x1 > Math.min(imageSize.width, canvas.x1) || box.y1 > Math.min(imageSize.height, canvas.y1)) return false;
  return chromeRects(facts).every((p) => {
    const m = cssRectMask(facts, p, 'chrome');
    return box.x1 <= m.x0 || box.x0 >= m.x1 || box.y1 <= m.y0 || box.y0 >= m.y1;
  });
}

/** The world-px box of one grid cell, in device px. */
function cellBox(facts: CaptureFacts, cx: number, cy: number): DeviceBox {
  const a = worldToDevice(facts, cx * CELL, cy * CELL);
  const b = worldToDevice(facts, (cx + 1) * CELL, (cy + 1) * CELL);
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

// ---------------------------------------------------------------------------
// The Factory glyph's legs (glyph-strokes, STRK-01)
// ---------------------------------------------------------------------------
//
// The legs are the H and V segments of `src/render/assets/factory.svg`, read from the file when a
// capture is measured, so a change to the art moves the sample lines with it. Each segment maps
// through the glyph box the machine layer reports (`glyphBoxOn`: the glyph Graphics' position and
// drawn size in the body's unrotated frame) to world px, then through the camera to device px,
// and is read across with the same coverage reader as an outline side. The renderer moves each
// leg's centreline so its edges sit on whole device pixels (`glyphGeometry.legCentre`) and puts
// the machine root on a whole device pixel, so the band read here is the same snapped band. The
// body frame equals the footprint's own frame only when the body is unrotated; a glyph whose drawn
// footprint isn't the scene's footprint is refused as not measured rather than mapped through a
// guess.

/** Sample lines taken per glyph leg, at most. */
export const LINES_PER_LEG = 5;

const FACTORY_SVG = new URL('../../src/render/assets/factory.svg', import.meta.url);
let factoryArt: GlyphArt | undefined;

/** The Factory glyph's art, parsed from the shipped asset file on first use. */
export function factoryGlyph(): GlyphArt {
  factoryArt ??= parseGlyphArt(readFileSync(fileURLToPath(FACTORY_SVG), 'utf8'));
  return factoryArt;
}

/**
 * The viewBox and the H and V segments of every `<path>` in an SVG whose paths use only absolute
 * M, H, V, axis-aligned L and Z commands (the shipped assets' authoring contract). Anything else
 * throws by name, so a glyph drawn with a curve can't be measured as if it were straight.
 */
export function parseGlyphArt(svg: string): GlyphArt {
  const body = svg.replace(/<!--[\s\S]*?-->/g, '');
  const vb = /viewBox="([^"]+)"/.exec(body);
  if (vb === null) throw new Error('parseGlyphArt: no viewBox');
  const [x, y, w, h] = vb[1].trim().split(/[\s,]+/).map(Number);
  const segments: GlyphSegment[] = [];
  let pathNo = 0;
  for (const m of body.matchAll(/<path\b([^>]*?)\/?>/g)) {
    const attrs = m[1];
    const attr = (name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];
    const d = attr('d');
    if (d === undefined) throw new Error('parseGlyphArt: a <path> has no d');
    const part = attr('data-part') ?? `path-${pathNo}`;
    pathNo++;
    const strokeWidth = Number(attr('stroke-width') ?? '1');
    const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
    const isCmd = (t: string | undefined) => t !== undefined && /^[A-Za-z]$/.test(t);
    let i = 0;
    const num = (): number => {
      const t = tokens[i++];
      if (t === undefined || isCmd(t)) throw new Error(`parseGlyphArt: ${part}: a command is missing a number`);
      return Number(t);
    };
    const push = (orient: 'H' | 'V', at: number, from: number, to: number) => {
      if (from !== to) segments.push({ leg: segments.length, part, orient, at, from, to, strokeWidth });
    };
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let cmd = '';
    while (i < tokens.length) {
      if (isCmd(tokens[i])) cmd = tokens[i++];
      else if (cmd === '' || cmd === 'Z') throw new Error(`parseGlyphArt: ${part}: a number with no command`);
      if (cmd === 'M') {
        cx = num();
        cy = num();
        sx = cx;
        sy = cy;
        cmd = 'L';
      } else if (cmd === 'H') {
        const nx = num();
        push('H', cy, cx, nx);
        cx = nx;
      } else if (cmd === 'V') {
        const ny = num();
        push('V', cx, cy, ny);
        cy = ny;
      } else if (cmd === 'L') {
        const nx = num();
        const ny = num();
        if (ny === cy) push('H', cy, cx, nx);
        else if (nx === cx) push('V', cx, cy, ny);
        else throw new Error(`parseGlyphArt: ${part}: a diagonal segment can't be read across as one width`);
        cx = nx;
        cy = ny;
      } else if (cmd === 'Z') {
        if (sy === cy) push('H', cy, cx, sx);
        else if (sx === cx) push('V', cx, cy, sy);
        else throw new Error(`parseGlyphArt: ${part}: a diagonal close`);
        cx = sx;
        cy = sy;
      } else {
        throw new Error(`parseGlyphArt: ${part}: command ${cmd} isn't an absolute M, H, V, L or Z`);
      }
    }
  }
  return { viewBox: { x, y, w, h }, segments };
}

/**
 * Measure each leg of one machine's Factory glyph: one row per segment, in file order. A machine
 * whose glyph isn't the Factory art has no rows.
 */
export function measureGlyphStrokes(
  image: DecodedImage,
  facts: CaptureFacts,
  node: CaptureNode,
  masks: readonly MaskRect[] = captureMasks(facts),
  art: GlyphArt = factoryGlyph(),
): GlyphLegRow[] {
  const g = node.glyph;
  if (g === null || g.subject !== 'factory' || node.cells.length === 0) return [];
  const xs = node.cells.map(([x]) => x);
  const ys = node.cells.map(([, y]) => y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const footW = (Math.max(...xs) - minX + 1) * CELL;
  const footH = (Math.max(...ys) - minY + 1) * CELL;
  const mismatch = Math.abs(g.box.footW - footW) > 1e-6 || Math.abs(g.box.footH - footH) > 1e-6;
  const ux = g.box.w / art.viewBox.w;
  const uy = g.box.h / art.viewBox.h;
  const q = deviceScale(facts);
  // The machine root sits on a whole device pixel (the renderer snaps it), and the glyph box's
  // position is read off the glyph Graphics, already snapped in the root's frame.
  const rootX = snapToDevicePixel(minX * CELL, q);
  const rootY = snapToDevicePixel(minY * CELL, q);
  const wx = (sx: number) => rootX + g.box.x + (sx - art.viewBox.x) * ux;
  const wy = (sy: number) => rootY + g.box.y + (sy - art.viewBox.y) * uy;
  const margin = sampleMargin(facts);
  return art.segments.map((seg) => {
    const base = {
      nodeId: node.id,
      leg: `leg-${seg.leg}`,
      segment: `${seg.part} ${seg.orient} ${seg.orient === 'V' ? 'x' : 'y'}=${seg.at} ${seg.from}-${seg.to}`,
      quantum: q,
      fitScale: ux,
      strokeWidth: seg.strokeWidth,
    };
    if (mismatch) {
      return {
        ...base,
        width: { measured: false as const, reason: `the glyph's drawn footprint ${g.box.footW}x${g.box.footH} px isn't the scene footprint ${footW}x${footH} px, so its frame can't be mapped (a rotated body?)` },
      };
    }
    const across: 'x' | 'y' = seg.orient === 'V' ? 'x' : 'y';
    // The drawn band: the snapped centreline, the table width either side of it.
    const drawn = legCentre(seg.at, seg.strokeWidth, across === 'x' ? ux : uy, q);
    const halfAcross = drawn.widthPx / 2 / q;
    const halfAlong = (seg.strokeWidth / 2) * (across === 'x' ? uy : ux);
    const at = across === 'x' ? wx(drawn.centre) : wy(drawn.centre);
    const toAlongWorld = (v: number) => (across === 'x' ? wy(v) : wx(v));
    const alongDev = (w: number) => (across === 'x' ? worldToDevice(facts, 0, w).y : worldToDevice(facts, w, 0).x);
    const acrossDev = (w: number) => (across === 'x' ? worldToDevice(facts, w, 0).x : worldToDevice(facts, 0, w).y);
    const lo = toAlongWorld(Math.min(seg.from, seg.to));
    const hi = toAlongWorld(Math.max(seg.from, seg.to));
    // Keep each line one device px clear of the strokes that join this leg at its two ends.
    const firstPx = Math.ceil(alongDev(lo + halfAlong)) + 1;
    const lastPx = Math.floor(alongDev(hi - halfAlong)) - 2;
    const candidates: number[] = [];
    for (let px = firstPx; px <= lastPx; px++) candidates.push(px);
    const lines = spread(candidates, LINES_PER_LEG);
    const band: StrokeBand = {
      across,
      outer: acrossDev(at - halfAcross),
      inner: acrossDev(at + halfAcross),
      lines,
      ...(lines.length === 0 ? { noLines: 'the leg has no room for a sample line clear of the strokes joining it' } : {}),
    };
    return { ...base, width: measureBand(image, band, masks, margin) };
  });
}

/**
 * Grade the glyph-strokes property: the outline rule applied to each Factory glyph's legs, chosen
 * by the live context's `antialiased` as `gradeOutlineSides` is. Each leg is held to the size
 * table's width for its stroke, `W(strokeWidth * fitScale, quantum)` device px: its core exactly
 * without antialiasing, its effective width within `AA_ON_TOLERANCE` with it. Without antialiasing
 * every leg's median core must also be equal (a leg that differs from the most common width is an
 * offender); with it, effective widths sit within `AA_ON_TOLERANCE` of each other. Either way, at
 * zoom 1 and the two boot zooms, no leg carries a fringe. A leg that wasn't measured is an offender.
 */
export function gradeGlyphStrokes(rows: readonly GlyphLegRow[], cell: CaptureCell, antialiased: boolean): Grade {
  const off = offenderList();
  const nodes = [...new Set(rows.map((r) => r.nodeId))];
  for (const id of nodes) {
    const legs = rows.filter((r) => r.nodeId === id);
    const who = `machine ${id} glyph`;
    const measured: { leg: string; core: number; fringe: number; effective: number; want: number; quantum: number }[] = [];
    for (const r of legs) {
      if (!r.width.measured) off.add(`${id}:${r.leg}`, 'unmeasured', `${who} ${r.leg} (${r.segment}): not measured (${r.width.reason})`);
      else {
        const want = W(r.strokeWidth * r.fitScale, r.quantum);
        measured.push({ leg: r.leg, core: r.width.core, fringe: r.width.fringe, effective: r.width.effective, want, quantum: r.quantum });
      }
    }
    if (measured.length < legs.length || measured.length === 0) continue;
    const list = (f: (s: (typeof measured)[number]) => number) => measured.map((s) => `${s.leg} ${round3(f(s))}`).join(', ');
    // The size table's width: legs that agree with each other at the wrong width read thinner or
    // heavier than every other glyph at this zoom.
    for (const s of measured) {
      if (!antialiased && s.core !== s.want) {
        off.add(`${id}:${s.leg}`, 'width', `${who} ${s.leg}: core ${s.core} off the table width ${s.want} at quantum ${round3(s.quantum)}`);
      } else if (antialiased && Math.abs(s.effective - s.want) > AA_ON_TOLERANCE + 1e-9) {
        off.add(`${id}:${s.leg}`, 'width', `${who} ${s.leg}: effective width ${round3(s.effective)} off the table width ${s.want} at quantum ${round3(s.quantum)}`);
      }
    }
    if (!antialiased) {
      const { odd, ref } = oddOnes(measured.map((s) => ({ leg: s.leg, v: s.core })));
      for (const { leg, v } of odd) off.add(`${id}:${leg}`, 'width', `${who} ${leg}: core ${v} against ${ref} on the other legs (${list((s) => s.core)})`);
    } else {
      const eff = measured.map((s) => s.effective);
      const spreadPx = Math.max(...eff) - Math.min(...eff);
      if (spreadPx > AA_ON_TOLERANCE + 1e-9) {
        const mid = median(eff);
        for (const s of measured) {
          if (Math.abs(s.effective - mid) > AA_ON_TOLERANCE / 2) off.add(`${id}:${s.leg}`, 'width', `${who} ${s.leg}: effective widths spread ${round3(spreadPx)} px, over ${AA_ON_TOLERANCE} (${list((x) => x.effective)})`);
        }
      }
    }
    if (cell.zoom === 1 || isBootZoom(cell.zoom)) {
      for (const s of measured) if (s.fringe !== 0) off.add(`${id}:${s.leg}`, 'fringe', `${who} ${s.leg}: grey fringe ${s.fringe} at zoom ${zoomId(cell.zoom)} (core ${s.core})`);
    }
  }
  const offenders = off.list();
  return gradeOf(`glyph strokes at ${cellLabel(cell)} (live antialias ${antialiased}): ${nodes.length} Factory glyphs, ${offenders.length} offenders`, offenders);
}

// ---------------------------------------------------------------------------
// Fault port rings (fault-ring, STRK-02)
// ---------------------------------------------------------------------------
//
// A bare fault port draws a core disc inside a ring (`machines.ts`, `NUB_FAULT_CORE_R` and
// `NUB_FAULT_RING_R` stroked `NUB_STROKE` wide), centred on the port's nub anchor. The measurer
// casts `RING_RAYS` rays from that centre. The rays pointing back into the machine are left out,
// because the ring overlaps the outline there. On each ray: the floor is the colour at the ray's
// far end and the ink the pixel farthest from it; the ring window is the pixels whose centres sit
// between the ring's inner and outer edges, widened by 0.75 px; the hole is the pixels strictly
// between the core's edge and the ring's inner edge. A ray with no ring-window pixel at coverage
// FRINGE_MIN or more is a gap. A ray whose hole holds no pixel nearer the floor than the ink
// (coverage below HOLE_FLOOR_MAX) has its hole closed. The ray's core counts the ring-window
// pixels at CORE_MIN or more; its effective width integrates the coverage along the ray. That threshold, not FRINGE_MIN, is used for
// the hole because the board's grid line runs through the nub's centre, and a grid pixel reads at
// a coverage of about 0.25.

/** Rays cast from a fault ring's centre, evenly spaced. */
export const RING_RAYS = 32;
/** A pixel below this coverage reads as floor for the ring's hole and for what lies beyond the ring. */
export const HOLE_FLOOR_MAX = 0.5;

/** Outward normals by side index, N=0, E=1, S=2, W=3. */
const SIDE_NORMALS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/**
 * Where a fault ring sits in device px and how far its rays reach, as the renderer draws it: the
 * centre snapped to a whole device pixel in the machine root's frame (the root itself on one), and
 * the ring `curvedW(NUB_STROKE, k)` device px wide around radius `NUB_FAULT_RING_R`, the size
 * table's curved-stroke width, so the rays sample the stroke that was drawn.
 */
function ringGeometry(facts: CaptureFacts, node: CaptureNode, port: CapturePort) {
  const k = deviceScale(facts);
  const a = nubAnchor(port.cell_x, port.cell_y, port.side);
  const minX = node.cells.length > 0 ? Math.min(...node.cells.map(([x]) => x)) * CELL : 0;
  const minY = node.cells.length > 0 ? Math.min(...node.cells.map(([, y]) => y)) * CELL : 0;
  const rootX = snapToDevicePixel(minX, k);
  const rootY = snapToDevicePixel(minY, k);
  const centre = worldToDevice(facts, rootX + snapToDevicePixel(a.x - minX, k), rootY + snapToDevicePixel(a.y - minY, k));
  const coreR = NUB_FAULT_CORE_R * k;
  const strokePx = curvedW(NUB_STROKE, k);
  const ringIn = NUB_FAULT_RING_R * k - strokePx / 2;
  const ringOut = NUB_FAULT_RING_R * k + strokePx / 2;
  const reach = ringOut + Math.max(2, Math.round(k));
  return { k, centre, coreR, ringIn, ringOut, reach };
}

/** Measure one fault port's ring. */
export function measureFaultRing(
  image: DecodedImage,
  facts: CaptureFacts,
  node: CaptureNode,
  port: CapturePort,
  masks: readonly MaskRect[] = captureMasks(facts),
): FaultRingRow {
  const base = { nodeId: node.id, port: port.index };
  const { k, centre: c, coreR, ringIn, ringOut, reach } = ringGeometry(facts, node, port);
  // The outline's band starts this far inside the anchor along the inward normal; a ray stays one
  // device px clear of it.
  const bandClear = (NUB_PUSH - INSET + chassisBandInsetsPx(k).outer) * k - 1;
  const [nx, ny] = SIDE_NORMALS[port.side & 3];
  const skips = new Map<string, number>();
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1);
  const rays: { gap: boolean; holeOpen: boolean; core: number; effective: number }[] = [];
  for (let i = 0; i < RING_RAYS; i++) {
    const th = (i * 2 * Math.PI) / RING_RAYS;
    const cos = Math.cos(th);
    const sin = Math.sin(th);
    if (reach * cos < -bandClear) {
      skip('the ray runs into the machine outline');
      continue;
    }
    const dx = nx * cos - ny * sin;
    const dy = nx * sin + ny * cos;
    const pix: { x: number; y: number; r: number }[] = [];
    const seen = new Set<number>();
    let offImage = false;
    for (let t = 0; t <= reach + 1e-9; t += 0.25) {
      const px = Math.floor(c.x + dx * t);
      const py = Math.floor(c.y + dy * t);
      if (px < 0 || py < 0 || px >= image.width || py >= image.height) {
        offImage = true;
        break;
      }
      const key = py * image.width + px;
      if (seen.has(key)) continue;
      seen.add(key);
      pix.push({ x: px, y: py, r: Math.hypot(px + 0.5 - c.x, py + 0.5 - c.y) });
    }
    if (offImage) {
      skip('the ray runs off the capture');
      continue;
    }
    const hit = masks.find((m) => pix.some((p) => p.x + 1 > m.x0 && p.x < m.x1 && p.y + 1 > m.y0 && p.y < m.y1));
    if (hit !== undefined) {
      skip(`the ray crosses ${hit.what}`);
      continue;
    }
    const colours = pix.map((p) => pixelAt(image, p.x, p.y));
    const floor = colours[colours.length - 1];
    let peak = 0;
    for (let j = 1; j < colours.length; j++) if (dist(colours[j], floor) > dist(colours[peak], floor)) peak = j;
    const ink = colours[peak];
    if (dist(ink, floor) < MIN_CONTRAST) {
      rays.push({ gap: true, holeOpen: true, core: 0, effective: 0 });
      continue;
    }
    if (lightness(ink) <= lightness(floor)) {
      skip("the ray's far end is lighter than the ring");
      continue;
    }
    const cov = colours.map((p) => coverageOf(p, floor, ink));
    if (pix.some((p, j) => p.r > ringOut + 0.75 && cov[j] >= HOLE_FLOOR_MAX)) {
      skip('other ink sits on the ray beyond the ring');
      continue;
    }
    let core = 0;
    let inked = false;
    let holeOpen = false;
    pix.forEach((p, j) => {
      if (p.r >= ringIn - 0.75 && p.r <= ringOut + 0.75) {
        if (cov[j] >= FRINGE_MIN) inked = true;
        if (cov[j] >= CORE_MIN) core++;
      }
      if (p.r > coreR && p.r < ringIn && cov[j] < HOLE_FLOOR_MAX) holeOpen = true;
    });
    // The effective width is the line integral of the coverage, interpolated bilinearly between
    // pixel centres, across the ring window. Summing whole pixels instead under-counts a thin grey
    // stroke on a diagonal ray, which visits fewer of its pixels than an axis-aligned one.
    const covAt = (x: number, y: number) => {
      const px = Math.min(image.width - 1, Math.max(0, x));
      const py = Math.min(image.height - 1, Math.max(0, y));
      return coverageOf(pixelAt(image, px, py), floor, ink);
    };
    let effective = 0;
    const step = 0.1;
    for (let t = Math.max(0, ringIn - 0.75); t <= ringOut + 0.75 + 1e-9; t += step) {
      const u = c.x + dx * t - 0.5;
      const v = c.y + dy * t - 0.5;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      const top = covAt(x0, y0) * (1 - fx) + covAt(x0 + 1, y0) * fx;
      const bottom = covAt(x0, y0 + 1) * (1 - fx) + covAt(x0 + 1, y0 + 1) * fx;
      effective += (top * (1 - fy) + bottom * fy) * step;
    }
    rays.push({ gap: !inked, holeOpen, core, effective });
  }
  if (rays.length === 0) return { ...base, ring: { measured: false, reason: `no ray could be read: ${skipText(skips)}` } };
  return {
    ...base,
    ring: {
      measured: true,
      rays: rays.length,
      skipped: RING_RAYS - rays.length,
      gaps: rays.filter((r) => r.gap).length,
      holeClosed: rays.filter((r) => !r.holeOpen).length,
      minCore: Math.min(...rays.map((r) => r.core)),
      minEffective: round3(Math.min(...rays.map((r) => r.effective))),
    },
  };
}

/**
 * Grade the fault-ring property: a ring fails on any gap, on a closed hole, and on a stroke under
 * one device px (chosen by the live context's `antialiased`: without antialiasing, a radial core
 * under 1 on some ray; with it, an effective width below 1). A ring that wasn't measured is an
 * offender.
 */
export function gradeFaultRing(rows: readonly FaultRingRow[], cell: CaptureCell, antialiased: boolean): Grade {
  const off = offenderList();
  for (const row of rows) {
    const key = `${row.nodeId}:fault-${row.port}`;
    const who = `machine ${row.nodeId} fault port ${row.port}`;
    const r = row.ring;
    if (!r.measured) {
      off.add(key, 'unmeasured', `${who}: not measured (${r.reason})`);
      continue;
    }
    if (r.gaps > 0) off.add(key, 'gap', `${who}: a gap in the ring on ${r.gaps} of ${r.rays} rays`);
    if (r.holeClosed > 0) off.add(key, 'hole', `${who}: the hole is filled on ${r.holeClosed} of ${r.rays} rays`);
    if (!antialiased && r.minCore < 1) off.add(key, 'floor', `${who}: radial core ${r.minCore} device px on some ray, under 1`);
    if (antialiased && r.minEffective < 1) off.add(key, 'floor', `${who}: effective width ${r.minEffective} device px on some ray, under 1`);
  }
  const offenders = off.list();
  return gradeOf(`fault rings at ${cellLabel(cell)}: ${rows.length} rings, ${offenders.length} offenders`, offenders);
}

// ---------------------------------------------------------------------------
// Belt end marks: plug caps and junction collars, and the masks they make
// ---------------------------------------------------------------------------

// The sizes below come from the size table functions the belt layer draws with, so the masks and
// the scan reach follow the drawn marks.

/** The plug cap's radius in world px in this capture. */
function capRadius(facts: CaptureFacts): number {
  return beltCapRadius(facts.camera.scale);
}

/** How far a plug cap reaches from its centre in world px: a fault-exit cap's ring reaches half its stroke past its radius. */
function capOuterRadius(facts: CaptureFacts, role: number | undefined): number {
  if (role !== PORT_ROLE.FAULT) return capRadius(facts);
  const q = deviceScale(facts);
  return faultCapRingRadius(facts.camera.scale, q) + faultCapRingStroke(q) / 2;
}

/** The junction collar's outer radius in world px (ring radius plus half its drawn stroke). */
function collarRadius(facts: CaptureFacts): number {
  return collarRingRadius(facts.camera.scale) + collarRingStroke(deviceScale(facts)) / 2;
}

/** The plug stem's width in world px in this capture. */
function stemWidth(facts: CaptureFacts): number {
  return plugStemWidth(deviceScale(facts));
}

/** One mark a belt draws at an end: a plug cap on a machine port, or a junction collar on a seam. */
export interface BeltEndMark {
  n: number;
  end: 'Head' | 'Tail';
  mark: 'cap' | 'collar';
  /** Where the mark is centred, in world px, snapped as the belt layer snaps it. */
  centre: { x: number; y: number };
  /** The port's anchor before snapping (a cap only): where its plug stem ends. */
  anchor?: { x: number; y: number };
  /** The port's side and role (a cap only). */
  side?: number;
  role?: number;
}

/**
 * Every mark one belt draws at its ends, in a fixed order that numbers them: 0 the Head, 1 the
 * Tail, 2 and up each further Tail plug of a fan-in. Mirrors `belts.ts` (`resolveEndAnchor`,
 * `resolveExtraTailAnchors` and the collar ownership rule): a seam is drawn by the Head that
 * ends there, as a collar, and a Tail seam draws nothing; a port end draws a cap at the port's
 * nub anchor.
 */
export function beltEndMarks(facts: CaptureFacts, belt: CaptureBelt): BeltEndMark[] {
  const q = deviceScale(facts);
  const nodes = new Map(facts.nodes.map((n) => [n.id, n]));
  const belts = new Map(facts.belts.map((b) => [b.id, b as unknown as BeltView]));
  const view = belt as unknown as BeltView;
  const portOf = (dock: CaptureBelt['docks'][number]) => {
    const node = nodes.get(dock.node);
    return node === undefined ? null : dockPort({ ports: node.ports } as unknown as NodeView, dock);
  };
  const capAt = (n: number, end: 'Head' | 'Tail', dock: CaptureBelt['docks'][number]): BeltEndMark | null => {
    const port = portOf(dock);
    if (port === null) return null;
    const anchor = nubAnchor(port.cell_x, port.cell_y, port.side);
    return { n, end, mark: 'cap', centre: { x: snapToDevicePixel(anchor.x, q), y: snapToDevicePixel(anchor.y, q) }, anchor, side: port.side, role: port.role };
  };
  const out: BeltEndMark[] = [];
  const head = belt.docks.find((d) => d.end === 'Head');
  if (head !== undefined) {
    const seam = beltSeamPoint(belts, view, 'Head');
    if (seam !== null) {
      const plotted = belt.collars[0];
      out.push({ n: 0, end: 'Head', mark: 'collar', centre: plotted ?? { x: snapToDevicePixel(seam.x, q), y: snapToDevicePixel(seam.y, q) } });
    } else {
      const cap = capAt(0, 'Head', head);
      if (cap !== null) out.push(cap);
    }
  }
  const tails = belt.docks.filter((d) => d.end === 'Tail');
  if (tails.length > 0 && beltSeamPoint(belts, view, 'Tail') === null) {
    const cap = capAt(1, 'Tail', tails[0]);
    if (cap !== null) out.push(cap);
  }
  tails.slice(1).forEach((dock, i) => {
    const cap = capAt(2 + i, 'Tail', dock);
    if (cap !== null) out.push(cap);
  });
  return out;
}

/**
 * The belt end plugs as masks: each cap's disc, each collar and, with `stems`, each plug stem (a
 * round-capped line `plugStemWidth` wide from the end tile's centre to the port anchor, drawn only on
 * a belt of more than one tile), in device px. The tread under a plug is hidden by design, so the
 * dash measurer doesn't read there; the stem runs between the rails, so the rail measurer leaves
 * stems out. `beltId` keeps one belt's plugs only.
 */
export function plugMasks(facts: CaptureFacts, beltId?: number, stems = true): MaskRect[] {
  const out: MaskRect[] = [];
  const collarR = collarRadius(facts);
  const h = stemWidth(facts) / 2;
  for (const belt of facts.belts) {
    if (beltId !== undefined && belt.id !== beltId) continue;
    for (const m of beltEndMarks(facts, belt)) {
      if (m.mark === 'collar') {
        out.push(worldBoxMask(facts, m.centre.x - collarR, m.centre.y - collarR, m.centre.x + collarR, m.centre.y + collarR, 'a belt end plug', MASK_CLEARANCE_PX));
        continue;
      }
      const r = capOuterRadius(facts, m.role);
      out.push(worldBoxMask(facts, m.centre.x - r, m.centre.y - r, m.centre.x + r, m.centre.y + r, 'a belt end plug', MASK_CLEARANCE_PX));
      if (stems && belt.tiles.length > 1 && m.anchor !== undefined) {
        const [ex, ey] = beltEndCell(belt.tiles, m.end);
        const sx = ex * CELL + CELL / 2;
        const sy = ey * CELL + CELL / 2;
        out.push(worldBoxMask(facts, Math.min(sx, m.anchor.x) - h, Math.min(sy, m.anchor.y) - h, Math.max(sx, m.anchor.x) + h, Math.max(sy, m.anchor.y) + h, 'a belt end plug', MASK_CLEARANCE_PX));
      }
    }
  }
  return out;
}

/** Every mask the belt measurers respect: `captureMasks` plus every belt's end plugs. */
export function beltMasks(facts: CaptureFacts): MaskRect[] {
  return [...captureMasks(facts), ...plugMasks(facts)];
}

// ---------------------------------------------------------------------------
// The belt dash and its low-zoom tick (belt-dash, STRK-02)
// ---------------------------------------------------------------------------
//
// A straight tile draws a 2 px centreline tread (`BELT_GEOM.band`), floored at one device pixel
// with its edges on whole device pixels (`treadBandAt`): at `treadDrawnAsDash` zooms a marching
// dash, 10 on and 6 off, and below that one static tick on the tile centre
// (`straightTickCommands`). The measurer walks the tile's centreline one device pixel at a time.
// At each step it reads the pixels across the drawn tread band against the floor halfway out to
// the rail, and the step is ink when any of them reaches coverage FRINGE_MIN. Corners are out of
// scope.
//
// The march phase isn't needed. A tile is two whole dash periods long, so in the dash pattern every
// unclipped dark run between two inked runs is one gap long (`BELT_GEOM.gap`). A shorter one is a
// hole inside a dash; a longer one, or a dark run at a tile end longer than one gap, is a dash that
// is missing. Below the switch, any dark run within the tick's extent is a gap. A device px at each
// tile end is left unread because the grid line crosses the tread there. Steps the belt's own end
// plug covers are skipped by design; a tile whose whole tread lies under its own plug isn't a subject.

/** How far a dark run may be off one dash gap before it counts as a hole or a missing dash, in device px. */
export const DASH_GAP_TOLERANCE_PX = 2;

interface DashColumn {
  /** The step's pixel index on the along axis. */
  along: number;
  state: 'read' | 'plug' | 'masked' | 'off';
  why?: string;
}

/** Where one straight tile's tread is read, in device px, and which steps can be read. */
function dashColumns(
  facts: CaptureFacts,
  imageSize: { width: number; height: number } | null,
  belt: CaptureBelt,
  n: number,
  masks: readonly MaskRect[],
  ownPlug: readonly MaskRect[],
) {
  const tile = belt.tiles[n];
  if (!('Straight' in tile.kind)) throw new Error(`dashColumns: belt ${belt.id} tile ${n} is a corner`);
  const q = deviceScale(facts);
  const c = worldToDevice(facts, snapToDevicePixel(tile.cell_x * CELL + CELL / 2, q), snapToDevicePixel(tile.cell_y * CELL + CELL / 2, q));
  const horizontal = tile.kind.Straight.axis === 0;
  const cAlong = horizontal ? c.x : c.y;
  const cAcross = horizontal ? c.y : c.x;
  const mode: 'dash' | 'tick' = treadDrawnAsDash(facts.camera.scale) ? 'dash' : 'tick';
  let lo: number;
  let hi: number;
  if (mode === 'dash') {
    const trim = Math.ceil(facts.dpr) + 1;
    lo = cAlong - (CELL / 2) * q + trim;
    hi = cAlong + (CELL / 2) * q - trim;
  } else {
    const tickXs = straightTickCommands(q)[0].points.filter((_, i) => i % 2 === 0);
    lo = cAlong + Math.min(...tickXs) * q + 1;
    hi = cAlong + Math.max(...tickXs) * q - 1;
  }
  // The drawn band's edges in device px from the snapped centre, from the renderer's own rule
  // (`treadBandAt`). An odd width sits one pixel further on the band's far side (W 1 is 0..+1,
  // W 3 is -1..+2), and the tile's rotation decides which screen side that is: a tile flowing the
  // other way draws the band mirrored. So the window is the band and its mirror together,
  // `-hi..+hi`, and the floor is read outside both.
  const half = treadBandAt(q).hi * q;
  const rb = railBandAt(q);
  const window: number[] = [];
  // A row is in the window when its centre lies inside that span, with a quarter pixel of slack
  // for a centre that is not exactly whole. The band's edges are on whole device pixels, so no
  // antialiased fringe reaches past them, and a wider window would reach the rail at the clamp.
  for (let p = Math.floor(cAcross - half - 1); p <= Math.ceil(cAcross + half + 1); p++) {
    if (p + 0.5 >= cAcross - half - 0.25 && p + 0.5 <= cAcross + half + 0.25) window.push(p);
  }
  if (window.length === 0) window.push(Math.floor(cAcross));
  // The floor is read halfway from the band's outer edge out to the rail's inner edge.
  const f = (half + (rb.d - rb.t)) / 2;
  const floorHi = Math.max(Math.floor(cAcross + f), Math.max(...window) + 1);
  const floorLo = Math.min(Math.floor(cAcross - f), Math.min(...window) - 1);
  const cols: DashColumn[] = [];
  for (let a = Math.ceil(lo); a + 1 <= hi; a++) {
    const box = horizontal ? { x0: a, y0: floorLo, x1: a, y1: floorHi } : { x0: floorLo, y0: a, x1: floorHi, y1: a };
    if (imageSize !== null && (box.x0 < 0 || box.y0 < 0 || box.x1 >= imageSize.width || box.y1 >= imageSize.height)) {
      cols.push({ along: a, state: 'off', why: 'the tread runs off the capture' });
      continue;
    }
    if (maskHit(ownPlug, box.x0, box.y0, box.x1, box.y1) !== undefined) {
      cols.push({ along: a, state: 'plug' });
      continue;
    }
    const hit = maskHit(masks, box.x0, box.y0, box.x1, box.y1);
    cols.push(hit === undefined ? { along: a, state: 'read' } : { along: a, state: 'masked', why: `the tread is under ${hit.what}` });
  }
  return { mode, horizontal, window, floorLo, floorHi, cols };
}

/** True when the tile's whole tread lies under its own belt's end plug: drawn hidden, so not a subject. */
export function dashHiddenByOwnPlug(facts: CaptureFacts, belt: CaptureBelt, n: number): boolean {
  const { cols } = dashColumns(facts, null, belt, n, [], plugMasks(facts, belt.id));
  return cols.length > 0 && cols.every((c) => c.state === 'plug');
}

/** Measure the tread of each straight tile of one belt (`keep` picks which), one row per tile. */
export function measureBeltDash(
  image: DecodedImage,
  facts: CaptureFacts,
  belt: CaptureBelt,
  masks: readonly MaskRect[] = beltMasks(facts),
  keep: (n: number) => boolean = () => true,
): BeltDashRow[] {
  const q = deviceScale(facts);
  const ownPlug = plugMasks(facts, belt.id);
  const rows: BeltDashRow[] = [];
  belt.tiles.forEach((tile, n) => {
    if (!('Straight' in tile.kind) || !keep(n)) return;
    const geo = dashColumns(facts, image, belt, n, masks, ownPlug);
    const base = { beltId: belt.id, tile: n, cell: `${tile.cell_x},${tile.cell_y}`, mode: geo.mode };
    const px = (along: number, across: number) => (geo.horizontal ? pixelAt(image, along, across) : pixelAt(image, across, along));
    // A step whose two floor pixels disagree can't be read either.
    for (const col of geo.cols) {
      if (col.state !== 'read') continue;
      if (dist(px(col.along, geo.floorLo), px(col.along, geo.floorHi)) > FLOOR_AGREE) {
        col.state = 'masked';
        col.why = 'the floor differs on the two sides of the tread';
      }
    }
    const read = geo.cols.filter((col) => col.state === 'read');
    if (read.length === 0) {
      const counts = new Map<string, number>();
      for (const col of geo.cols) {
        const why = col.state === 'plug' ? "the belt's own end plug" : (col.why ?? col.state);
        counts.set(why, (counts.get(why) ?? 0) + 1);
      }
      rows.push({ ...base, stroke: { measured: false, reason: geo.cols.length === 0 ? 'the tread has no device pixel to read' : `no step could be read: ${skipText(counts)}` } });
      return;
    }
    let ink: Rgb | null = null;
    let inkDist = 0;
    for (const col of read) {
      const floor = px(col.along, geo.floorLo);
      for (const p of geo.window) {
        const d = dist(px(col.along, p), floor);
        if (d > inkDist) {
          inkDist = d;
          ink = px(col.along, p);
        }
      }
    }
    const stepInk = new Map<number, { inked: boolean; core: number; effective: number }>();
    for (const col of read) {
      const floor = px(col.along, geo.floorLo);
      const covs = ink === null || inkDist < MIN_CONTRAST ? geo.window.map(() => 0) : geo.window.map((p) => coverageOf(px(col.along, p), floor, ink as Rgb));
      stepInk.set(col.along, { inked: covs.some((v) => v >= FRINGE_MIN), core: covs.filter((v) => v >= CORE_MIN).length, effective: covs.reduce((s, v) => s + v, 0) });
    }
    // Dark runs: a run touching a tile end or a step that couldn't be read is clipped.
    const runs: { len: number; clipped: boolean }[] = [];
    let len = 0;
    let clippedStart = true;
    geo.cols.forEach((col, i) => {
      const s = col.state === 'read' ? (stepInk.get(col.along)?.inked ? 'ink' : 'dark') : 'blocked';
      if (s === 'dark') {
        len++;
        if (i === geo.cols.length - 1) runs.push({ len, clipped: true });
        return;
      }
      if (len > 0) runs.push({ len, clipped: clippedStart || s === 'blocked' });
      len = 0;
      clippedStart = s === 'blocked';
    });
    const expGap = BELT_GEOM.gap * q;
    const gapRuns =
      geo.mode === 'dash'
        ? runs.filter((r) => (r.clipped ? r.len > expGap + DASH_GAP_TOLERANCE_PX : Math.abs(r.len - expGap) > DASH_GAP_TOLERANCE_PX))
        : runs;
    const inked = read.map((col) => stepInk.get(col.along)).filter((v) => v !== undefined && v.inked) as { core: number; effective: number }[];
    rows.push({
      ...base,
      stroke: {
        measured: true,
        gaps: gapRuns.length,
        longestGapPx: gapRuns.length === 0 ? 0 : Math.max(...gapRuns.map((r) => r.len)),
        readPx: read.length,
        core: inked.length === 0 ? 0 : median(inked.map((v) => v.core)),
        effective: inked.length === 0 ? 0 : round3(median(inked.map((v) => v.effective))),
      },
    });
  });
  return rows;
}

/**
 * Grade the belt-dash property: a tile fails on any gap; below the switch zoom a tick also fails
 * when it is thinner than one device px (chosen by the live context's `antialiased`: without
 * antialiasing, core under 1; with it, effective under 1). A tile that wasn't measured is an
 * offender.
 */
export function gradeBeltDash(rows: readonly BeltDashRow[], cell: CaptureCell, antialiased: boolean): Grade {
  const off = offenderList();
  for (const row of rows) {
    const key = `${row.beltId}:tile-${row.tile}`;
    const who = `belt ${row.beltId} tile ${row.tile} (cell ${row.cell}, ${row.mode})`;
    const s = row.stroke;
    if (!s.measured) {
      off.add(key, 'unmeasured', `${who}: not measured (${s.reason})`);
      continue;
    }
    if (s.gaps > 0) off.add(key, 'gap', `${who}: ${s.gaps} gap${s.gaps === 1 ? '' : 's'} in the ${row.mode}, the longest ${s.longestGapPx} device px (${s.readPx} px read)`);
    else if (row.mode === 'tick' && !antialiased && s.core < 1) off.add(key, 'floor', `${who}: the tick's core is ${s.core} device px, under 1`);
    else if (row.mode === 'tick' && antialiased && s.effective < 1) off.add(key, 'floor', `${who}: the tick's effective width is ${s.effective} device px, under 1`);
  }
  const offenders = off.list();
  return gradeOf(`belt dash at ${cellLabel(cell)}: ${rows.length} straight tiles, ${offenders.length} offenders`, offenders);
}

// ---------------------------------------------------------------------------
// The belt band (belt-band, STRK-04)
// ---------------------------------------------------------------------------
//
// A belt's lane, between its rails, is filled one ramp step off the board, so a run still reads as a
// belt when zoomed out. For each straight tile the measurer reads two strips across flow, from the
// inner edge of each rail (device rows `-d + t` and the mirror, `d` and `t` from `railBandAt`) to one
// device pixel short of the tread's edge (`ceil(Wd / 2)`, with `Wd` the size table's tread width), at
// every device pixel along the tile's half cell either side of its snapped centre. That is where the
// tile's band is drawn, so the pixels at a seam between two tiles are read by both. Below the tread
// detail cut the tick stands only on the tile centre, so there the centre rows outside the tick are
// read too, except in an end column the tile shares with a corner. At a fractional quantum the half
// cell either side of the centre isn't a whole number of device px, so the read reaches one column
// into the next tile, and a corner draws its own tread on the centreline there; that pixel belongs
// to the corner, not to this tile's lane. A straight neighbour's tick stands at its own centre, so
// the shared column beside a straight is still read.
//
// Each pixel passes when every channel is within `BAND_TOLERANCE` of the band colour (`ramp[1]`).
// Along the tile, a column whose read pixels all show the board colour (`ramp[0]`, within the same
// tolerance) is a seam: the band leaves a gap there that a person sees as the run breaking. Pixels
// under a mask (plugs, collars, item dots, cables, labels, chrome) are skipped, and a tile left with
// no pixel to read is not measured. A tile whose whole strip lies under its own belt's end plug is
// drawn hidden and isn't a subject, as for the dash.

/** The band fill colour: the locked ramp's second step, one off the board. */
export const BAND_COLOUR = LOCKED_SKIN.palette.ramp[1];
/** The board colour: the locked ramp's first step. */
export const BOARD_COLOUR = LOCKED_SKIN.palette.ramp[0];
/** How far each channel may sit from the band (or board) colour and still read as it. */
export const BAND_TOLERANCE = 8;

/** The rail ink: the locked ramp's last step, which both rails are drawn in. */
export const RAIL_INK = LOCKED_SKIN.palette.ramp[4];

/**
 * A lane read. `offPx` counts every pixel off the band colour, and `strayPx` the ones among them
 * that aren't a band-to-rail blend (`isBandRailBlend`): the board showing through, pure rail ink,
 * or anything else.
 */
export type BandResult =
  | { measured: true; readPx: number; offPx: number; strayPx: number; seamCols: number; offColours: string }
  | { measured: false; reason: string };

/** One straight belt tile's lane, as measured. */
export interface BeltBandRow {
  beltId: number;
  tile: number;
  cell: string;
  band: BandResult;
}

function rgbOf(c: number): Rgb {
  return [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff];
}

function near(p: Rgb, c: Rgb, tol: number): boolean {
  return Math.abs(p[0] - c[0]) <= tol && Math.abs(p[1] - c[1]) <= tol && Math.abs(p[2] - c[2]) <= tol;
}

function hexOf(p: Rgb): string {
  return `0x${((p[0] << 16) | (p[1] << 8) | p[2]).toString(16).padStart(6, '0')}`;
}

/**
 * True when `p` is the band colour blended part of the way towards the rail ink and is still more
 * band than rail: it sits on the line from `BAND_COLOUR` to `RAIL_INK`, within `BAND_TOLERANCE` of
 * it, past the band and short of half way. That is the colour a rail's edge leaves on the lane row
 * beside it when the page composites the canvas. The board colour (the band missing), pure rail
 * ink (a rail grown into the lane) and any other colour aren't.
 */
export function isBandRailBlend(p: Rgb): boolean {
  const band = rgbOf(BAND_COLOUR);
  const d = sub(rgbOf(RAIL_INK), band);
  const t = dot(sub(p, band), d) / dot(d, d);
  if (t <= 0 || t >= 0.5) return false;
  return dist(p, [band[0] + d[0] * t, band[1] + d[1] * t, band[2] + d[2] * t]) <= BAND_TOLERANCE;
}

/**
 * Where one straight tile's lane is read, in device px: every column along the tile's band and,
 * for each, the rows across it. `along` and `across` are pixel indices on the image's axes once
 * mapped by `horizontal`.
 */
function bandStrip(facts: CaptureFacts, belt: CaptureBelt, n: number): { horizontal: boolean; columns: { along: number; rows: number[] }[] } {
  const tile = belt.tiles[n];
  if (!('Straight' in tile.kind)) throw new Error(`bandStrip: belt ${belt.id} tile ${n} is a corner`);
  const q = deviceScale(facts);
  const c = worldToDevice(facts, snapToDevicePixel(tile.cell_x * CELL + CELL / 2, q), snapToDevicePixel(tile.cell_y * CELL + CELL / 2, q));
  const horizontal = tile.kind.Straight.axis === 0;
  const cAlong = Math.round(horizontal ? c.x : c.y);
  const cAcross = Math.round(horizontal ? c.y : c.x);
  const { d, t } = railBandAt(q);
  const reach = Math.ceil((CELL / 2) * q);
  const tread = Math.ceil(W(BELT_GEOM.band, q) / 2);
  const strips: number[] = [];
  for (let p = cAcross - d + t; p <= cAcross - tread - 1; p++) strips.push(p);
  for (let p = cAcross + tread; p <= cAcross + d - t - 1; p++) strips.push(p);
  const centre: number[] = [];
  let tickLo = Infinity;
  let tickHi = -Infinity;
  if (!treadDrawnAsDash(facts.camera.scale)) {
    for (let p = cAcross - tread; p <= cAcross + tread - 1; p++) centre.push(p);
    // One device px of margin past each end of the tick, for an antialiased end.
    const tickXs = straightTickCommands(q)[0].points.filter((_, i) => i % 2 === 0);
    tickLo = Math.floor(cAlong + Math.min(...tickXs) * q) - 1;
    tickHi = Math.ceil(cAlong + Math.max(...tickXs) * q);
  }
  // At an end that meets a corner, the centre rows stop at the last column whose pixel lies wholly
  // inside the tile's half cell (`inner`, no more than `reach`); see the section comment.
  const inner = Math.floor((CELL / 2) * q);
  const cornerAt = (end: -1 | 1) =>
    belt.tiles.some(
      (t, i) =>
        Math.abs(i - n) === 1 &&
        'Corner' in t.kind &&
        (horizontal ? t.cell_x - tile.cell_x === end && t.cell_y === tile.cell_y : t.cell_y - tile.cell_y === end && t.cell_x === tile.cell_x),
    );
  const centreLo = cornerAt(-1) ? cAlong - inner : cAlong - reach;
  const centreHi = cornerAt(1) ? cAlong + inner - 1 : cAlong + reach - 1;
  const columns: { along: number; rows: number[] }[] = [];
  for (let a = cAlong - reach; a <= cAlong + reach - 1; a++) {
    const readCentre = a >= centreLo && a <= centreHi && (a < tickLo || a > tickHi);
    columns.push({ along: a, rows: readCentre ? [...strips, ...centre].sort((x, y) => x - y) : strips });
  }
  return { horizontal, columns };
}

/** True when every lane pixel of the tile lies under its own belt's end plug: drawn hidden, so not a subject. */
export function bandHiddenByOwnPlug(facts: CaptureFacts, belt: CaptureBelt, n: number): boolean {
  const own = plugMasks(facts, belt.id);
  if (own.length === 0) return false;
  const { horizontal, columns } = bandStrip(facts, belt, n);
  let any = false;
  for (const col of columns) {
    for (const r of col.rows) {
      any = true;
      const [x, y] = horizontal ? [col.along, r] : [r, col.along];
      if (maskHit(own, x, y, x, y) === undefined) return false;
    }
  }
  return any;
}

/** Measure the lane of each straight tile of one belt (`keep` picks which), one row per tile. */
export function measureBeltBand(
  image: DecodedImage,
  facts: CaptureFacts,
  belt: CaptureBelt,
  masks: readonly MaskRect[] = beltMasks(facts),
  keep: (n: number) => boolean = () => true,
): BeltBandRow[] {
  const band = rgbOf(BAND_COLOUR);
  const board = rgbOf(BOARD_COLOUR);
  const rows: BeltBandRow[] = [];
  belt.tiles.forEach((tile, n) => {
    if (!('Straight' in tile.kind) || !keep(n)) return;
    const base = { beltId: belt.id, tile: n, cell: `${tile.cell_x},${tile.cell_y}` };
    const { horizontal, columns } = bandStrip(facts, belt, n);
    const all = columns.flatMap((c) => c.rows);
    if (all.length === 0) {
      rows.push({ ...base, band: { measured: false, reason: 'the lane has no device pixel between a rail and the tread at this zoom' } });
      return;
    }
    // Only the masks that reach this tile, so each pixel checks a handful.
    const a0 = columns[0].along;
    const a1 = columns[columns.length - 1].along;
    const r0 = Math.min(...all);
    const r1 = Math.max(...all);
    const box = horizontal ? { x0: a0, y0: r0, x1: a1, y1: r1 } : { x0: r0, y0: a0, x1: r1, y1: a1 };
    const local = masks.filter((m) => box.x1 + 1 > m.x0 && box.x0 < m.x1 && box.y1 + 1 > m.y0 && box.y0 < m.y1);
    const skips = new Map<string, number>();
    const off = new Map<string, number>();
    let read = 0;
    let offPx = 0;
    let strayPx = 0;
    let seamCols = 0;
    for (const col of columns) {
      let colRead = 0;
      let colBoard = 0;
      for (const r of col.rows) {
        const [x, y] = horizontal ? [col.along, r] : [r, col.along];
        if (x < 0 || y < 0 || x >= image.width || y >= image.height) {
          skips.set('off the capture', (skips.get('off the capture') ?? 0) + 1);
          continue;
        }
        const hit = maskHit(local, x, y, x, y);
        if (hit !== undefined) {
          skips.set(`under ${hit.what}`, (skips.get(`under ${hit.what}`) ?? 0) + 1);
          continue;
        }
        const p = pixelAt(image, x, y);
        read++;
        colRead++;
        if (near(p, board, BAND_TOLERANCE)) colBoard++;
        if (!near(p, band, BAND_TOLERANCE)) {
          offPx++;
          if (!isBandRailBlend(p)) strayPx++;
          const h = hexOf(p);
          off.set(h, (off.get(h) ?? 0) + 1);
        }
      }
      if (colRead > 0 && colBoard === colRead) seamCols++;
    }
    if (read === 0) {
      rows.push({ ...base, band: { measured: false, reason: `no lane pixel could be read: ${skipText(skips)}` } });
      return;
    }
    const offColours = [...off.entries()]
      .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
      .slice(0, 3)
      .map(([h, c]) => `${h} x ${c}`)
      .join(', ');
    rows.push({ ...base, band: { measured: true, readPx: read, offPx, strayPx, seamCols, offColours } });
  });
  return rows;
}

/**
 * Grade the belt-band property: a tile fails on any lane pixel off the band colour or any
 * board-coloured column, and a tile that wasn't measured is an offender. The failure says which:
 * `seam` for a board-coloured column, `colour` for lane pixels that aren't a band-to-rail blend,
 * `blend` for the rest.
 */
export function gradeBeltBand(rows: readonly BeltBandRow[], cell: CaptureCell): Grade {
  const off = offenderList();
  for (const row of rows) {
    const key = `${row.beltId}:band-${row.tile}`;
    const who = `belt ${row.beltId} tile ${row.tile} (cell ${row.cell})`;
    const b = row.band;
    if (!b.measured) {
      off.add(key, 'unmeasured', `${who}: not measured (${b.reason})`);
      continue;
    }
    if (b.seamCols > 0) off.add(key, 'seam', `${who}: ${b.seamCols} board-coloured column${b.seamCols === 1 ? '' : 's'} along the run`);
    const blendPx = b.offPx - b.strayPx;
    if (b.strayPx > 0) off.add(key, 'colour', `${who}: ${b.strayPx} of ${b.readPx} lane px off the band colour ${hexOf(rgbOf(BAND_COLOUR))} and not a blend towards the rail ink, of ${b.offPx} off it in all, most often ${b.offColours}`);
    if (blendPx > 0) off.add(key, 'blend', `${who}: ${blendPx} of ${b.readPx} lane px blended from the band colour ${hexOf(rgbOf(BAND_COLOUR))} towards the rail ink ${hexOf(rgbOf(RAIL_INK))}${b.strayPx === 0 ? `, most often ${b.offColours}` : ''}`);
  }
  const offenders = off.list();
  return gradeOf(`belt band at ${cellLabel(cell)}: ${rows.length} straight tiles, ${offenders.length} offenders`, offenders);
}

// ---------------------------------------------------------------------------
// Rail width against outline width (rail-vs-outline, STRK-03)
// ---------------------------------------------------------------------------

/** The median core and effective width of every measured outline side in one capture. */
export function outlineWidthOf(outlines: readonly MachineOutline[]): OutlineWidth {
  const sides = outlines.flatMap((m) => SIDES.map((s) => m.sides[s])).filter((s): s is Extract<SideResult, { measured: true }> => s.measured);
  if (sides.length === 0) return { measured: false, reason: 'no machine outline side was measured in this capture' };
  return { measured: true, core: median(sides.map((s) => s.core)), effective: round3(median(sides.map((s) => s.effective))), sides: sides.length };
}

/**
 * Measure one belt's rails across its straight tiles (`keep` picks which): three sample lines per
 * rail per tile, each reading from the lane's floor out across the rail to the board beyond it.
 * `outline` is the median outline width of the same capture, carried on the row for the page.
 */
export function measureRailWidth(
  image: DecodedImage,
  facts: CaptureFacts,
  belt: CaptureBelt,
  outline: OutlineWidth,
  masks: readonly MaskRect[] = [...captureMasks(facts), ...plugMasks(facts, undefined, false)],
  keep: (n: number) => boolean = () => true,
): RailRow {
  const q = deviceScale(facts);
  const rb = railBandAt(q);
  const bh = (BELT_GEOM.band / 2) * q;
  // Start two device px past the plug stem's edge (and past the tread band), so a rail wider than it
  // should be still lies on the line, but at least one device px inside the rail's inner edge, so
  // the line holds lane floor at its inner end at low zoom too.
  const inner = Math.min(Math.max(bh + 1, (stemWidth(facts) / 2) * q + 2), rb.d - rb.t - 1);
  const beyond = Math.max(1, Math.round(((CELL / 2 - BELT_GEOM.laneHalf) / 2) * q));
  const trim = Math.ceil(facts.dpr) + 1;
  const readings: { core: number; fringe: number; effective: number }[] = [];
  const skips = new Map<string, number>();
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1);
  let attempts = 0;
  belt.tiles.forEach((tile, n) => {
    if (!('Straight' in tile.kind) || !keep(n)) return;
    const c = worldToDevice(facts, snapToDevicePixel(tile.cell_x * CELL + CELL / 2, q), snapToDevicePixel(tile.cell_y * CELL + CELL / 2, q));
    const horizontal = tile.kind.Straight.axis === 0;
    const cAlong = horizontal ? c.x : c.y;
    const cAcross = horizontal ? c.y : c.x;
    const lo = cAlong - (CELL / 2) * q + trim;
    const hi = cAlong + (CELL / 2) * q - trim;
    for (const frac of [0.25, 0.5, 0.75]) {
      const a = Math.floor(lo + frac * (hi - lo));
      for (const s of [-1, 1]) {
        attempts++;
        const from = Math.floor(cAcross + s * inner);
        const to = Math.floor(cAcross + s * (rb.d + beyond));
        const idx: number[] = [];
        for (let p = from; s > 0 ? p <= to : p >= to; p += s) idx.push(p);
        const [p0, p1] = [Math.min(from, to), Math.max(from, to)];
        const box = horizontal ? { x0: a, y0: p0, x1: a, y1: p1 } : { x0: p0, y0: a, x1: p1, y1: a };
        if (box.x0 < 0 || box.y0 < 0 || box.x1 >= image.width || box.y1 >= image.height) {
          skip('the line runs off the capture');
          continue;
        }
        const hit = maskHit(masks, box.x0, box.y0, box.x1, box.y1);
        if (hit !== undefined) {
          skip(`the line crosses ${hit.what}`);
          continue;
        }
        const r = readSampleLine(idx.map((p) => (horizontal ? pixelAt(image, a, p) : pixelAt(image, p, a))));
        if (r.ok) readings.push(r);
        else skip(r.reason);
      }
    }
  });
  const rail: SideResult =
    readings.length === 0
      ? { measured: false, reason: attempts === 0 ? 'the belt has no straight tile here' : `all ${attempts} sample lines skipped: ${skipText(skips)}` }
      : {
          measured: true,
          core: median(readings.map((r) => r.core)),
          fringe: median(readings.map((r) => r.fringe)),
          effective: round3(median(readings.map((r) => r.effective))),
          lines: readings.length,
          skipped: attempts - readings.length,
        };
  const ratio = rail.measured && outline.measured ? `${rail.core}:${outline.core}` : '';
  return { beltId: belt.id, rail, outline, ratio };
}

/**
 * Grade the rail-vs-outline property: a belt fails when its rails' median core is wider than the
 * median outline core of the same capture. Every belt's ratio is in the explanation either way. A
 * rail or an outline that wasn't measured is an offender.
 */
export function gradeRailVsOutline(rows: readonly RailRow[], cell: CaptureCell): Grade {
  const off = offenderList();
  const notes: string[] = [];
  for (const row of rows) {
    const key = `${row.beltId}:rail`;
    const who = `belt ${row.beltId} rail`;
    if (!row.rail.measured) off.add(key, 'unmeasured', `${who}: not measured (${row.rail.reason})`);
    if (!row.outline.measured) off.add(key, 'unmeasured', `${who}: no outline to compare with (${row.outline.reason})`);
    if (!row.rail.measured || !row.outline.measured) continue;
    if (row.rail.core > row.outline.core) off.add(key, 'width', `${who}: core ${row.rail.core} device px, wider than the outline's ${row.outline.core} (rail : outline ${row.ratio})`);
    else notes.push(`${who} : outline ${row.ratio}`);
  }
  const offenders = off.list();
  return gradeOf(`rail against outline at ${cellLabel(cell)}: ${rows.length} belts, ${offenders.length} offenders`, offenders, notes);
}

// ---------------------------------------------------------------------------
// Cap size against a cell (cap-in-cell, STRK-03)
// ---------------------------------------------------------------------------
//
// One scan line through each mark. For a plug cap it runs along the machine side the port sits on,
// moved `ceil(dpr)` device px outward (a fault-exit cap's scan, and a cap too small to reach that
// far, stays on the first pixel row outside the side): through the centre it would run along the
// grid line at the cell edge, and the plug stem and the machine lie along the other axis. A collar is scanned
// horizontally through its centre, as far each way as `capReach` says. The ink is the colour at the
// centre and the floor the darkest pixel near the mark; the mark's edge is where coverage drops below HOLE_FLOOR_MAX (half way to the ink, so
// a grid line or a stem doesn't extend it). A fault-exit cap and a collar are rings with something
// darker inside, so one dark run that ink follows within 1.5 times the ink run before it is crossed.

/** Measure each end mark of one belt (`keep` picks which by its number), one row per mark. */
export function measureCapWidth(
  image: DecodedImage,
  facts: CaptureFacts,
  belt: CaptureBelt,
  masks: readonly MaskRect[] = captureMasks(facts),
  keep: (n: number) => boolean = () => true,
): CapRow[] {
  const q = deviceScale(facts);
  const cellPx = CELL * q;
  const reach = capReach(facts);
  const rows: CapRow[] = [];
  for (const m of beltEndMarks(facts, belt)) {
    if (!keep(m.n)) continue;
    const native = m.mark === 'collar' ? SIZE_TABLE.collar.native : m.role === PORT_ROLE.FAULT ? SIZE_TABLE.faultCap.native : SIZE_TABLE.beltCap.native;
    const tablePx = Math.ceil(Math.max(native, MARKER_MAX_ACROSS) * q) + 1;
    const scan = capScan(facts, m);
    const band = m.mark === 'cap' ? readCapBand(image, facts, belt, m, capCentrePixel(facts, m), masks) : undefined;
    const base = { beltId: belt.id, n: m.n, end: m.end, mark: m.mark, cellPx: round3(cellPx), tablePx, ...(band === undefined ? {} : { band }) };
    const coords: { x: number; y: number }[] = [];
    for (let j = -reach; j <= reach; j++) coords.push(scan.alongX ? { x: scan.centre + j, y: scan.line } : { x: scan.line, y: scan.centre + j });
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (first.x < 0 || first.y < 0 || last.x >= image.width || last.y >= image.height) {
      rows.push({ ...base, cap: { measured: false, reason: 'the scan runs off the capture' } });
      continue;
    }
    const hit = maskHit(masks, first.x, first.y, last.x, last.y);
    if (hit !== undefined) {
      rows.push({ ...base, cap: { measured: false, reason: `the scan crosses ${hit.what}` } });
      continue;
    }
    const colours = coords.map((p) => pixelAt(image, p.x, p.y));
    const ink = colours[reach];
    // The board floor is the darkest step of the ramp. The scan's own ends can land on a
    // neighbouring rail or on caps merged into one blob, so the floor is the darkest pixel in a box
    // a cell wider than the scan around the mark.
    const floor = darkestAround(image, coords[reach], reach + Math.ceil(cellPx / 2));
    if (dist(ink, floor) < MIN_CONTRAST) {
      rows.push({ ...base, cap: { measured: false, reason: 'no mark stands out from the floor at its centre' } });
      continue;
    }
    const cov = (j: number) => coverageOf(colours[reach + j], floor, ink);
    const ringed = m.mark === 'collar' || m.role === PORT_ROLE.FAULT;
    const rails = capRailSpans(facts, belt, m, scan);
    let trimmed = false;
    const walk = (dir: 1 | -1): number => {
      let extent = 0;
      let holeLeft = ringed;
      let j = 1;
      while (j <= reach) {
        if (cov(dir * j) >= HOLE_FLOOR_MAX) {
          extent = j;
          j++;
          continue;
        }
        if (holeLeft) {
          const holeMax = Math.ceil(1.5 * (extent + 1)) + 1;
          let k = j;
          while (k <= reach && k - j < holeMax && cov(dir * k) < HOLE_FLOOR_MAX) k++;
          if (k <= reach && k - j < holeMax) {
            holeLeft = false;
            j = k;
            continue;
          }
        }
        break;
      }
      // A run that ends on the outer edge of the end tile's own rail ends at the rail: the cap
      // reaches the rail but no further, since it would show on the board past the rail otherwise.
      const last = scan.centre + dir * extent;
      const rail = rails.find((r) => (dir > 0 ? last === r.hi : last === r.lo));
      if (extent > 0 && rail !== undefined) {
        extent = Math.max(0, dir * ((dir > 0 ? rail.lo - 1 : rail.hi + 1) - scan.centre));
        trimmed = true;
      }
      return extent;
    };
    let widthPx = walk(-1) + walk(1) + 1;
    // A cap that covered the rail and stopped on its outer edge would read short by the rail's
    // width after that trim. Its radius outward along the port normal, toward the stem, crosses no
    // rail, so a trimmed width is held to at least twice that radius.
    if (trimmed) widthPx = Math.max(widthPx, 2 * capOutwardRun(image, facts, m, floor, ink, reach));
    rows.push({ ...base, cap: { measured: true, widthPx, offsetPx: scan.offset } });
  }
  return rows;
}

/**
 * How many device px of a plug cap lie on the line from the machine side outward along the port
 * normal, starting at the first pixel outside the side: its outward radius. Pixels count while
 * their coverage between `floor` and `ink` is at least `CORE_MIN`, so a half-covered edge pixel
 * blending the stem with a corner's tread mark beyond the cap doesn't lengthen it.
 */
function capOutwardRun(image: DecodedImage, facts: CaptureFacts, m: BeltEndMark, floor: Rgb, ink: Rgb, reach: number): number {
  if (m.side === undefined) return 0;
  const d = worldToDevice(facts, m.centre.x, m.centre.y);
  const [nx, ny] = SIDE_NORMALS[m.side & 3];
  const first = (c: number, n: number) => (n > 0 ? Math.floor(wholeIfClose(c)) : n < 0 ? Math.ceil(wholeIfClose(c)) - 1 : Math.floor(wholeIfClose(c)));
  const x0 = first(d.x, nx);
  const y0 = first(d.y, ny);
  let n = 0;
  while (n <= reach) {
    const x = x0 + nx * n;
    const y = y0 + ny * n;
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) break;
    if (coverageOf(pixelAt(image, x, y), floor, ink) < CORE_MIN) break;
    n++;
  }
  return n;
}

/**
 * The pixel a plug cap's colour is read from: the one beside its snapped centre on the outside of
 * the machine side. Below the machine detail cut the machine's block covers the inner half of the
 * cap, so the pixel under the centre on the inside is the machine's.
 */
function capCentrePixel(facts: CaptureFacts, m: BeltEndMark): { x: number; y: number } {
  const d = worldToDevice(facts, m.centre.x, m.centre.y);
  const [nx, ny] = m.side === undefined ? [0, 0] : SIDE_NORMALS[m.side & 3];
  const first = (c: number, n: number) => (n < 0 ? Math.ceil(wholeIfClose(c)) - 1 : Math.floor(wholeIfClose(c)));
  return { x: first(d.x, nx), y: first(d.y, ny) };
}

/**
 * A device coordinate that is a whole number up to float error, as a snapped point is, read as
 * that whole number, so `floor` doesn't put it one pixel short.
 */
function wholeIfClose(v: number): number {
  const r = Math.round(v);
  return Math.abs(v - r) < 1e-6 ? r : v;
}

/**
 * The device-px spans, inclusive, along a plug cap's scan where its own end tile's two rails lie,
 * or none for a collar or a fan-in's further Tail plug. The cap of a belt's Head or first Tail
 * sits on the end tile's open edge and its scan runs across the lane there, so the rails cross it
 * `d` device px either side of the tile centre, the same on a corner as on a straight tile. An Out
 * cap and a rail are both `ramp[4]`, so where a cap fills the lane between the rails the scan
 * alone can't tell where the cap stops.
 */
function capRailSpans(facts: CaptureFacts, belt: CaptureBelt, m: BeltEndMark, scan: { alongX: boolean }): { lo: number; hi: number }[] {
  if (m.mark !== 'cap' || m.n > 1) return [];
  const tile = m.end === 'Head' ? belt.tiles[belt.tiles.length - 1] : belt.tiles[0];
  if (tile === undefined) return [];
  const q = deviceScale(facts);
  const c = worldToDevice(facts, snapToDevicePixel(tile.cell_x * CELL + CELL / 2, q), snapToDevicePixel(tile.cell_y * CELL + CELL / 2, q));
  const across = Math.round(scan.alongX ? c.x : c.y);
  const rb = railBandAt(q);
  return [
    { lo: across - rb.d, hi: across - rb.d + rb.t - 1 },
    { lo: across + rb.d - rb.t, hi: across + rb.d - 1 },
  ];
}

/**
 * How far a cap scan reads each way from the mark's centre, in device px: half a cell or the cap's
 * own radius, whichever is larger, plus two. A mark wider than its cell always reads wider than the
 * cell, a lone cap reads its whole width, and at zoom 1 and above the scan stays short enough to fit
 * a tile beside the board's edge. Caps merged into one blob read as wide as the scan.
 */
function capReach(facts: CaptureFacts): number {
  const k = deviceScale(facts);
  return Math.ceil(Math.max((CELL * k) / 2, capRadius(facts) * k)) + 2;
}

/** The darkest pixel within `r` device px of `at` (clipped to the image). */
function darkestAround(image: DecodedImage, at: { x: number; y: number }, r: number): Rgb {
  let best = pixelAt(image, at.x, at.y);
  for (let y = Math.max(0, at.y - r); y <= Math.min(image.height - 1, at.y + r); y++) {
    for (let x = Math.max(0, at.x - r); x <= Math.min(image.width - 1, at.x + r); x++) {
      const p = pixelAt(image, x, y);
      if (lightness(p) < lightness(best)) best = p;
    }
  }
  return best;
}

/** The scan line through one end mark: which axis it runs along, its fixed pixel line, its centre pixel, its outward offset. */
function capScan(facts: CaptureFacts, m: BeltEndMark): { alongX: boolean; line: number; centre: number; offset: number } {
  const raw = worldToDevice(facts, m.centre.x, m.centre.y);
  const d = { x: wholeIfClose(raw.x), y: wholeIfClose(raw.y) };
  if (m.mark === 'collar' || m.side === undefined) return { alongX: true, line: Math.floor(d.y), centre: Math.floor(d.x), offset: 0 };
  // A fault-exit cap is a ring around a small core: moved off its centre the scan would start in
  // the ring's hole, so it runs through the centre. A cap smaller than `ceil(dpr) + 1` device px
  // in radius has no pixel on the line that far out, so it is scanned on the first pixel row
  // outside the machine side. In the capture matrix that is only at zoom 0.25 and ratios 1 and
  // 1.18, where a cell is under 10 device px and the minor grid lines aren't drawn.
  const k = deviceScale(facts);
  const reachesOut = capOuterRadius(facts, m.role) * k >= Math.ceil(facts.dpr) + 1;
  const offset = m.role === PORT_ROLE.FAULT || !reachesOut ? 0 : Math.ceil(facts.dpr);
  const [nx, ny] = SIDE_NORMALS[m.side & 3];
  // The pixel line `offset` device px out from the centre, rounded away from the cell edge on both
  // sides. `floor` alone rounds toward the edge on a north or west port when the point lands on a
  // whole pixel, which it does once the camera translate is snapped, and puts the scan on the grid
  // line drawn along that edge.
  const out = (c: number, n: number) => (n > 0 ? Math.floor(c + offset) : n < 0 ? Math.ceil(c - offset) - 1 : Math.floor(c));
  // With no offset the line is the first pixel row fully outside the machine's cell edge. Snapping
  // can put the cap's centre up to half a device px inside that edge, and the row through the
  // centre then still holds the machine's antialiased edge. The edge is the port's anchor less the
  // nub's push past the inset.
  const edge = m.anchor === undefined ? null : worldToDevice(facts, m.anchor.x - nx * (NUB_PUSH - INSET), m.anchor.y - ny * (NUB_PUSH - INSET));
  const lineAt = (c: number, e: number | undefined, n: number) => {
    if (offset > 0 || e === undefined) return out(c, n);
    return n > 0 ? Math.ceil(wholeIfClose(Math.max(c, e))) : Math.floor(wholeIfClose(Math.min(c, e))) - 1;
  };
  // A port on the north or south side: the scan runs along x, moved along y.
  if (nx === 0) return { alongX: true, line: lineAt(d.y, edge?.y, ny), centre: Math.floor(d.x), offset };
  return { alongX: false, line: lineAt(d.x, edge?.x, nx), centre: Math.floor(d.y), offset };
}

/**
 * The device-px box the band beside a plug cap is read from, or null when the belt has no straight
 * lane to read there. It sits on the nearest straight tile to the cap, on the part of the lane
 * clear of the tile's centre tick (`TICK_HALF` either side of the centre) and of the plug stems,
 * whose round ends reach 4 world px past a tile centre: on a straight end tile, 9 to 15 world px
 * past its centre, away from the cap; on a later tile, 9 to 15 world px short of its centre, on the
 * side the cap is. A one-tile belt reads 6 world px either side of the centre, clear of its caps.
 * Corners are passed over, since their tread marks lie across the lane. Across the lane the box
 * keeps one device px inside each rail's inner edge.
 */
function capBandBox(facts: CaptureFacts, belt: CaptureBelt, m: BeltEndMark): DeviceBox | null {
  if (m.mark !== 'cap') return null;
  const q = deviceScale(facts);
  const tiles = belt.tiles;
  const step = m.end === 'Head' ? -1 : 1;
  const endAt = m.end === 'Head' ? tiles.length - 1 : 0;
  let at = -1;
  let near = 0;
  let far = 0;
  let sign = 1;
  for (let i = endAt; i >= 0 && i < tiles.length; i += step) {
    const t = tiles[i];
    if (!('Straight' in t.kind)) continue;
    const axisX = t.kind.Straight.axis === 0;
    const toward = (a: CaptureBelt['tiles'][number], b: CaptureBelt['tiles'][number]) => Math.sign(axisX ? b.cell_x - a.cell_x : b.cell_y - a.cell_y);
    if (tiles.length === 1) {
      [near, far, sign] = [-6, 6, 1];
    } else if (i === endAt) {
      [near, far, sign] = [9, 15, toward(t, tiles[i + step])];
    } else {
      [near, far, sign] = [-15, -9, toward(tiles[i - step], t)];
    }
    at = i;
    break;
  }
  if (at < 0 || sign === 0) return null;
  const t = tiles[at];
  const horizontal = 'Straight' in t.kind && t.kind.Straight.axis === 0;
  const c = worldToDevice(facts, snapToDevicePixel(t.cell_x * CELL + CELL / 2, q), snapToDevicePixel(t.cell_y * CELL + CELL / 2, q));
  const cAlong = horizontal ? c.x : c.y;
  const cAcross = Math.round(horizontal ? c.y : c.x);
  const a = cAlong + sign * near * q;
  const b = cAlong + sign * far * q;
  // The pixels whose centres lie in the range.
  const along0 = Math.ceil(Math.min(a, b) - 0.5);
  const along1 = Math.floor(Math.max(a, b) - 0.5) + 1;
  const rb = railBandAt(q);
  const inner = rb.d - rb.t;
  const across0 = cAcross - inner + 1;
  const across1 = cAcross + inner - 1;
  if (along1 <= along0 || across1 <= across0) return null;
  return horizontal ? { x0: along0, y0: across0, x1: along1, y1: across1 } : { x0: across0, y0: along0, x1: across1, y1: along1 };
}

const rgbNumber = (c: Rgb): number => (c[0] << 16) | (c[1] << 8) | c[2];

/**
 * A plug cap's centre colour against the band beside it along its belt. The centre colour is the
 * pixel at `at` (`capCentrePixel`). The band is the most common colour among the unmasked pixels
 * of `capBandBox` (on a tie, the darker), so a tread dash or an item dot crossing part of the box
 * doesn't stand in for the fill.
 */
function readCapBand(
  image: DecodedImage,
  facts: CaptureFacts,
  belt: CaptureBelt,
  m: BeltEndMark,
  at: { x: number; y: number },
  masks: readonly MaskRect[],
): CapBandResult {
  const box = capBandBox(facts, belt, m);
  if (box === null) return { read: false, reason: 'the belt has no straight lane beside this cap to read the band from' };
  const cx = at.x;
  const cy = at.y;
  if (box.x0 < 0 || box.y0 < 0 || box.x1 > image.width || box.y1 > image.height || cx < 0 || cy < 0 || cx >= image.width || cy >= image.height) {
    return { read: false, reason: 'the band or the cap centre lies off the capture' };
  }
  const counts = new Map<number, { n: number; c: Rgb }>();
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      if (maskHit(masks, x, y, x, y) !== undefined) continue;
      const c = pixelAt(image, x, y);
      const k = rgbNumber(c);
      const had = counts.get(k);
      counts.set(k, { n: (had?.n ?? 0) + 1, c });
    }
  }
  let best: { n: number; c: Rgb } | undefined;
  for (const v of counts.values()) {
    if (best === undefined || v.n > best.n || (v.n === best.n && lightness(v.c) < lightness(best.c))) best = v;
  }
  if (best === undefined) return { read: false, reason: 'every pixel of the band beside it is under a mask' };
  const centre = pixelAt(image, cx, cy);
  return { read: true, centre: rgbNumber(centre), band: rgbNumber(best.c), distance: round3(dist(centre, best.c)) };
}

/** The zooms the size table bound is graded at: below zoom 1, where caps used to grow. */
const CAP_SIZE_ZOOMS: readonly number[] = [0.25, 0.5, 0.75];

/** The device-px box one end mark's scan reads. */
function capScanBox(facts: CaptureFacts, m: BeltEndMark): DeviceBox {
  const reach = capReach(facts);
  const s = capScan(facts, m);
  return s.alongX ? { x0: s.centre - reach, y0: s.line, x1: s.centre + reach + 1, y1: s.line + 1 } : { x0: s.line, y0: s.centre - reach, x1: s.line + 1, y1: s.centre + reach + 1 };
}

/**
 * Grade the cap-in-cell property. A mark fails when it is wider than one cell; at zooms 0.25, 0.5
 * and 0.75 also when it is wider than the size table's bound (`tablePx`); and a plug cap fails at
 * every zoom when its centre colour is less than `MIN_CONTRAST` from the band on the nearest
 * straight tile of its belt. A mark that wasn't measured, or a cap whose band wasn't read, is an offender.
 */
export function gradeCapInCell(rows: readonly CapRow[], cell: CaptureCell): Grade {
  const off = offenderList();
  const sized = typeof cell.zoom === 'number' && CAP_SIZE_ZOOMS.includes(cell.zoom);
  for (const row of rows) {
    const key = `${row.beltId}:collar-${row.n}`;
    const who = `belt ${row.beltId} ${row.end} ${row.mark}`;
    if (!row.cap.measured) off.add(key, 'unmeasured', `${who}: not measured (${row.cap.reason})`);
    else {
      if (row.cap.widthPx > row.cellPx) off.add(key, 'size', `${who}: ${row.cap.widthPx} device px wide in a cell of ${row.cellPx} px`);
      if (sized && row.cap.widthPx > row.tablePx) off.add(key, 'size', `${who}: ${row.cap.widthPx} device px wide, over the size table's ${row.tablePx} px`);
    }
    if (row.band === undefined) continue;
    if (!row.band.read) off.add(key, 'unmeasured', `${who}: band contrast not read (${row.band.reason})`);
    else if (row.band.distance < MIN_CONTRAST) {
      off.add(key, 'contrast', `${who}: centre ${hexOf(rgbOf(row.band.centre))} is ${row.band.distance} from the band beside it along the belt (${hexOf(rgbOf(row.band.band))}), under ${MIN_CONTRAST}`);
    }
  }
  const offenders = off.list();
  return gradeOf(`caps against cells at ${cellLabel(cell)}: ${rows.length} marks, ${offenders.length} offenders`, offenders);
}

// ---------------------------------------------------------------------------
// Item dots against the size table (dot-in-cell, STRK-03)
// ---------------------------------------------------------------------------
//
// Each item dot is read from its plotted centre (`facts.itemDots`), mapped to device px through
// the snapped camera translate. The centre lands on a pixel corner, and the pixel below and right
// of it is the centre pixel. From there one run goes along the row and one down the column,
// counting contiguous dot ink (`isDotInk`, red over blue by more than 40, which no ramp colour
// reaches), at most `ceil(tablePx / 2)` pixels each way: a run that long on both sides is already
// over the bound, so reading further would only skip more dots. The width is the shorter of the
// two runs. On a full belt the slot pitch is 8 world px,
// 2 device px at 0.25 against a dot about 3 across, so neighbours on the same belt merge with this
// dot along the flow. Across the flow the next belt is a cell away, so the shorter run is the
// dot's own diameter. An oversized dot is wide on both axes, so the shorter run still catches it.
//
// The bound is under the cell at every quantum the capture set boots at (`ceil(11.2q) + 1` against
// `32q`, 4 against 8 at the smallest), so a dot within the bound fits its cell, and the grade checks
// the bound alone.
//
// What else is warm: a faulted chassis and its alert ring, the sand and clay machine tints, the
// low-zoom machine block, and a fault-exit cap. A dot whose scan box touches a machine, a label, a
// cable (drawn above the items, comet heads included), an alert ring or a belt end plug is
// skipped: it is not a subject. Those masks are fixed to the world, so every tile of a cell skips
// the same dots. A chrome panel or the canvas edge differs per tile, so a dot one tile can't read
// is left for another, and one no tile read is a never-clear offender.

/**
 * One dot's reading. `atLeast` is set when a run reached the end of its scan, so the true width may
 * be larger than `widthPx`.
 */
export type DotResult = { measured: true; widthPx: number; rowPx: number; columnPx: number; atLeast: boolean } | { measured: false; reason: string };

/** One item dot against its cell and the size table's marker bound. */
export interface DotRow {
  /** The dot's index in `facts.itemDots`, which is its key: `dot-<index>`. */
  dot: number;
  /** The dot's plotted centre, world px. */
  x: number;
  y: number;
  cellPx: number;
  /** The widest the size table lets a dot be, in device px: `ceil(MARKER_MAX_ACROSS x q) + 1`. */
  tablePx: number;
  width: DotResult;
}

/** The size table's bound on a marker's width in device px at quantum `q`: the 0.35-cell cap, rounded up, plus one pixel. */
export function markerBoundPx(q: number): number {
  return Math.ceil(MARKER_MAX_ACROSS * q) + 1;
}

/** How far a dot's runs read each way from the centre pixel: half the bound, rounded up, so `2 x reach + 1` is over it. */
function dotReach(q: number): number {
  return Math.ceil(markerBoundPx(q) / 2);
}

/** The pixel below and right of a dot's snapped centre. */
function dotCentrePixel(facts: CaptureFacts, dot: { x: number; y: number }): { x: number; y: number } {
  const d = worldToDevice(facts, dot.x, dot.y);
  return { x: Math.floor(wholeIfClose(d.x)), y: Math.floor(wholeIfClose(d.y)) };
}

/** The device-px box one dot's scan reads: `dotReach` each way from the centre pixel. */
function dotScanBox(facts: CaptureFacts, dot: { x: number; y: number }): DeviceBox {
  const reach = dotReach(deviceScale(facts));
  const c = dotCentrePixel(facts, dot);
  return { x0: c.x - reach, y0: c.y - reach, x1: c.x + reach + 1, y1: c.y + reach + 1 };
}

/**
 * The masks that skip a dot, all fixed to the world: each machine cell, each label box, each cable
 * segment, each alert ring and each belt end plug (caps and collars, not the dark stems).
 */
export function dotMasks(facts: CaptureFacts): MaskRect[] {
  const out: MaskRect[] = [...labelMasks(facts), ...cableMasks(facts), ...alertRingMasks(facts), ...plugMasks(facts, undefined, false)];
  for (const n of facts.nodes) {
    if (n.isLabel) continue;
    for (const [cx, cy] of n.cells) out.push(worldBoxMask(facts, cx * CELL, cy * CELL, (cx + 1) * CELL, (cy + 1) * CELL, 'a machine', MASK_CLEARANCE_PX));
  }
  return out;
}

/** The first of `masks` one dot's scan box touches, if any. */
function dotMaskHit(facts: CaptureFacts, dot: { x: number; y: number }, masks: readonly MaskRect[]): MaskRect | undefined {
  const b = dotScanBox(facts, dot);
  return maskHit(masks, b.x0, b.y0, b.x1 - 1, b.y1 - 1);
}

/**
 * Measure one item dot's width in device px: the shorter of the runs of dot ink along its centre
 * pixel's row and column, each at most `dotReach` either side. A dot whose scan box runs off the
 * capture or crosses one of `masks`, or with no dot ink at its centre, is not measured.
 */
export function measureDotWidth(
  image: DecodedImage,
  facts: CaptureFacts,
  dot: { x: number; y: number },
  masks: readonly MaskRect[] = [...dotMasks(facts), ...facts.labelWords.map((w) => cssRectMask(facts, w, 'label words'))],
): DotResult {
  const reach = dotReach(deviceScale(facts));
  const c = dotCentrePixel(facts, dot);
  const box = dotScanBox(facts, dot);
  if (box.x0 < 0 || box.y0 < 0 || box.x1 > image.width || box.y1 > image.height) return { measured: false, reason: 'the scan runs off the capture' };
  const hit = dotMaskHit(facts, dot, masks);
  if (hit !== undefined) return { measured: false, reason: `the scan crosses ${hit.what}` };
  const ink = (x: number, y: number) => isDotInk(image.data, (y * image.width + x) << 2);
  if (!ink(c.x, c.y)) return { measured: false, reason: 'no dot ink at its centre' };
  let atLeast = false;
  const run = (dx: number, dy: number): number => {
    let n = 0;
    while (n < reach && ink(c.x + dx * (n + 1), c.y + dy * (n + 1))) n++;
    if (n === reach) atLeast = true;
    return n;
  };
  const rowPx = run(-1, 0) + run(1, 0) + 1;
  const columnPx = run(0, -1) + run(0, 1) + 1;
  const widthPx = Math.min(rowPx, columnPx);
  return { measured: true, widthPx, rowPx, columnPx, atLeast: atLeast && widthPx === 2 * reach + 1 };
}

/**
 * Grade the dot-in-cell property. A dot fails when it is wider than the size table's marker bound
 * (`tablePx`), which is under its cell (see above). A dot that wasn't measured is an offender.
 */
export function gradeDotInCell(rows: readonly DotRow[], cell: CaptureCell): Grade {
  const off = offenderList();
  for (const row of rows) {
    const key = `dot-${row.dot}`;
    const who = `item dot ${row.dot} at world (${round3(row.x)}, ${round3(row.y)})`;
    if (!row.width.measured) {
      off.add(key, 'unmeasured', `${who}: not measured (${row.width.reason})`);
      continue;
    }
    const w = row.width;
    if (w.widthPx > row.tablePx) {
      off.add(key, 'size', `${who}: ${w.atLeast ? 'at least ' : ''}${w.widthPx} device px wide, over the size table's ${row.tablePx} px in a cell of ${row.cellPx} px (row ${w.rowPx}, column ${w.columnPx})`);
    }
  }
  const offenders = off.list();
  return gradeOf(`item dots against cells at ${cellLabel(cell)}: ${rows.length} dots, ${offenders.length} offenders`, offenders);
}

// ===========================================================================
// Overlay rings and the alert ring (plan 108-07)
// ===========================================================================
//
// The rings pass holds the board on a faulted tick with one machine selected and the real pointer
// on another (`board.capture.ts`), and these read what that puts on screen:
//
// - THE HOVER RING, around the hovered cell, in the chassis outline's own ink (`ramp[4]`) and
//   touching it from outside. The eye can't tell the two apart, so each side is read as one merged
//   run, outside the ring to inside the chassis, with the same coverage reader as an outline side.
//   The run must be wider than the chassis alone by at least one device px and by no more than the
//   ring's table width, `W(1, q)`. The hovered machine is a one-cell idle machine, so its chassis is
//   in that ink and the ring sits on its own outline.
// - THE SELECTION OUTLINE, in the build accent, over the chassis. Read by accent coverage (below),
//   so the grey chassis under it and the board floor both read as no ink. Each side must equal the
//   table width `W(2, q)`.
// - THE ROTATE HANDLE'S RING, the build-accent circle of radius 7 diagonally outside the selection's
//   top-right corner. Read on rays from its centre like a fault ring: no gap, and at least one device
//   px on every ray.
// - THE ALERT RING, 2u wide and 3u outside a faulted machine's box, in the fault accent at the alpha
//   of its blink. Read by accent coverage scaled by that alpha, on a sample line at every device px
//   along each side, so a short gap shows.
//
// Sides are read on their straight part only: the hover ring and the selection outline are rounded
// rects (corner radius 8 on a 2 px inset, and the selection's corner ticks reach 6 or 10 px), and
// every port nub on a side sits over the ring there. A side whose straight part a port nub or a
// docked belt's plug covers entirely is reported as covered and left out of the grade: the eye sees
// the plug there, not the ring. A side with room for a line that still can't be read is not
// measured, and that is an offender.
//
// ACCENT COVERAGE. The board's floor, its grid lines, a belt rail, an idle chassis and the rotate
// handle's disc are all on one grey ramp (`ramp[0]` to `ramp[4]`), and each accent stands off that
// ramp. Taking the grey direction out of both the pixel and the accent before projecting gives a
// coverage that reads 0 on every grey and 1 on the accent, so a grid line beside a ring or the
// chassis under the selection never reads as ink. A pixel whose colour is off the grey-to-accent
// blend (a green working chassis, a yellow label) is refused, as the outline reader refuses one.

/** The machines a rings capture shows, by node id, and the alpha its alert ring is drawn at. */
export interface RingTargets {
  hover?: number;
  select?: number;
  fault?: number;
  /** The alert ring's alpha at the pinned render clock (`alertRingAlpha`); the blink's peak when absent. */
  faultAlpha?: number;
}

/** The hover ring's and the selection outline's corner radius, in world px (`overlay.ts` RADIUS). */
export const OVERLAY_RADIUS = 8;
/** The hover ring's stroke, in world px (`overlay.ts` hoverRing). */
export const HOVER_STROKE = 1;
/** The selection outline's stroke, in world px (`overlay.ts` showSelection). */
export const SELECTION_STROKE = 2;
/** The rotate handle's ring radius and stroke, in world px (`overlay.ts` drawRotateHandle). */
export const ROTATE_R = 7;
export const ROTATE_STROKE = 1.5;

/** The alert ring's alpha at the top of its blink: the highest `faultBlinkAlpha` over one loop (0.8). */
export const ALERT_PEAK_ALPHA = Math.max(...Array.from({ length: FRAMES }, (_, f) => faultBlinkAlpha(f)));

/**
 * A ring whose strongest pixel reads under this share of the alpha the clock draws it at is refused:
 * it isn't the blink the capture pinned. A ring one device px wide split evenly over two pixels
 * still reads half its alpha, so this sits under a half.
 */
export const ALERT_ALPHA_MIN_SHARE = 0.4;

/**
 * How far under one device px an antialiased alert ring's effective width may read before it fails
 * the floor. The ring is alpha-blended and the blend is rounded to 8 bits a channel, so a fully
 * covered pixel reads its alpha to within about 0.01: the first live run read a ring exactly one
 * device px wide at 0.997.
 */
export const ALERT_BLEND_ROUNDING = 0.02;

/** The board ramp's grey direction, `ramp[4] - ramp[0]`, as a unit vector. */
const GREY_AXIS: Rgb = (() => {
  const d = sub(rgbOf(LOCKED_SKIN.palette.ramp[4]), rgbOf(LOCKED_SKIN.palette.ramp[0]));
  const n = Math.sqrt(dot(d, d));
  return [d[0] / n, d[1] / n, d[2] / n];
})();

/**
 * The floor every accent reading is taken against: the board colour. Any grey on the ramp would do,
 * since the grey direction is taken out, so a line or ray whose end lands on a grid line, a rail or
 * another shape still reads against the board.
 */
const ACCENT_FLOOR: Rgb = rgbOf(LOCKED_SKIN.palette.ramp[0]);

/** `v` with its component along the board's grey ramp taken out. */
function deGrey(v: Rgb): Rgb {
  const t = dot(v, GREY_AXIS);
  return [v[0] - t * GREY_AXIS[0], v[1] - t * GREY_AXIS[1], v[2] - t * GREY_AXIS[2]];
}

/**
 * How much of `accent` a pixel holds over `floor`, with the grey ramp taken out of both, clamped to
 * [0, 1], and how far the pixel sits off the floor-to-accent blend once the grey is out (RGB
 * distance). Every grey reads 0; the accent reads 1.
 */
export function accentCoverage(pixel: Rgb, floor: Rgb, accent: Rgb): { cov: number; off: number } {
  const d = deGrey(sub(accent, floor));
  const v = deGrey(sub(pixel, floor));
  const len2 = dot(d, d);
  if (len2 === 0) return { cov: 0, off: Math.sqrt(dot(v, v)) };
  const raw = dot(v, d) / len2;
  const c = Math.min(1, Math.max(0, raw));
  return { cov: c, off: dist(v, [d[0] * c, d[1] * c, d[2] * c]) };
}

/** One line read by accent coverage: `peak` is the strongest raw coverage on it, before any alpha scaling. */
export type AccentLineReading =
  | { ok: true; core: number; fringe: number; effective: number; peak: number; inked: boolean }
  | { ok: false; reason: string };

/**
 * Read one stroke of `accent` off one sample line, outside to inside, against the board colour.
 * `alpha` is the alpha the stroke is drawn at: coverage is read against it, so a fully covered
 * pixel of a ring drawn at 0.8 reads 1. A line with no accent on it reads `inked: false` and a core
 * of 0, not unread: a missing ring is a width of 0. A line is refused when a pixel in the stroke is
 * off the blend, or when other ink of the accent sits on the line apart from the stroke.
 */
export function readAccentLine(pixels: readonly Rgb[], accent: Rgb, alpha = 1): AccentLineReading {
  const n = pixels.length;
  if (n < 3) return { ok: false, reason: 'the line is shorter than 3 px' };
  const raw = pixels.map((p) => accentCoverage(p, ACCENT_FLOOR, accent));
  let peakAt = 0;
  for (let k = 1; k < n; k++) if (raw[k].cov > raw[peakAt].cov) peakAt = k;
  const peak = raw[peakAt].cov;
  if (peak < FRINGE_MIN * alpha) return { ok: true, core: 0, fringe: 0, effective: 0, peak, inked: false };
  const cov = raw.map((r) => Math.min(1, r.cov / alpha));
  let start = peakAt;
  while (start - 1 >= 0 && cov[start - 1] >= FRINGE_MIN) start--;
  let end = peakAt;
  while (end + 1 <= n - 1 && cov[end + 1] >= FRINGE_MIN) end++;
  for (let k = start; k <= end; k++) if (raw[k].off > OFF_BLEND_MAX) return { ok: false, reason: 'a pixel of another colour touches the stroke' };
  for (let k = 0; k < n; k++) {
    if ((k < start || k > end) && cov[k] >= FRINGE_MIN) return { ok: false, reason: 'other ink of the same colour sits on the line beside the stroke' };
  }
  let core = 0;
  let fringe = 0;
  let effective = 0;
  for (let k = start; k <= end; k++) {
    if (cov[k] >= CORE_MIN) core++;
    else fringe++;
    effective += cov[k];
  }
  return { ok: true, core, fringe, effective, peak, inked: true };
}

/** A world-px box. */
interface WorldBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The world-px box of a set of footprint cells. */
function cellsBox(cells: readonly (readonly [number, number])[]): WorldBox {
  const xs = cells.map(([x]) => x);
  const ys = cells.map(([, y]) => y);
  return { x0: Math.min(...xs) * CELL, y0: Math.min(...ys) * CELL, x1: (Math.max(...xs) + 1) * CELL, y1: (Math.max(...ys) + 1) * CELL };
}

/**
 * One side of the hover ring or the selection outline. Measured: the median core, fringe and
 * effective width over the lines that carry the ring, the lines read, the lines that carry no ring
 * at all (`gaps`, a missing stretch of the selection), and the thinnest core and effective width
 * on any inked line. Not measured: why, and `covered` when a port nub or a belt plug covers the
 * whole side.
 */
export type RingSideResult =
  | { measured: true; core: number; fringe: number; effective: number; lines: number; skipped: number; gaps: number; minCore: number; minEffective: number }
  | { measured: false; reason: string }
  | { measured: false; covered: true; reason: string };

/** One side of an axis-aligned ring, in device px, with the pixel range each sample line reads. */
interface RingBand extends StrokeBand {
  side: SideName;
  /** The first and last pixel index on the `across` axis a line reads, margins included. */
  first: number;
  last: number;
  /** Why the whole side is covered, when a nub or a plug covers its straight part. */
  covered?: string;
}

/** How far a port nub reaches along its side, by role: the fault ring with its stroke, or the plain disc. */
function nubReach(role: number): number {
  return role === PORT_ROLE.FAULT ? NUB_FAULT_RING_R + NUB_STROKE / 2 : NUB_R;
}

/**
 * One side of a ring around `box`: the band from `outerIn` to `innerIn` world px inside the box edge
 * (negative is outside), lines along the side from `alongIn` world px in from each end, clear of the
 * port nubs on that side by half a device px, and off every plug mask. `marginOut` and `marginIn`
 * are the device px read past the band on the outer and inner side. With `every`, a line at every
 * device px; otherwise up to `LINES_PER_SIDE`, spread.
 */
function ringBand(
  facts: CaptureFacts,
  node: CaptureNode,
  box: WorldBox,
  side: SideName,
  band: { outerIn: number; innerIn: number; alongIn: number; marginOut: number; marginIn: number; every: boolean },
  plugs: readonly MaskRect[],
): RingBand {
  const across: 'x' | 'y' = side === 'left' || side === 'right' ? 'x' : 'y';
  const edge = side === 'left' ? box.x0 : side === 'right' ? box.x1 : side === 'top' ? box.y0 : box.y1;
  const inward = side === 'left' || side === 'top' ? 1 : -1;
  const at = (w: number) => (across === 'x' ? worldToDevice(facts, w, 0).x : worldToDevice(facts, 0, w).y);
  const alongDev = (w: number) => (across === 'x' ? worldToDevice(facts, 0, w).y : worldToDevice(facts, w, 0).x);
  const outer = at(edge + inward * band.outerIn);
  const inner = at(edge + inward * band.innerIn);
  const outsideFirst = outer < inner;
  const lo = Math.min(outer, inner);
  const hi = Math.max(outer, inner);
  const first = Math.ceil(lo - 0.5) - (outsideFirst ? band.marginOut : band.marginIn);
  const last = Math.floor(hi - 0.5) + (outsideFirst ? band.marginIn : band.marginOut);
  const alongLo = across === 'x' ? box.y0 : box.x0;
  const alongHi = across === 'x' ? box.y1 : box.x1;
  const firstPx = Math.ceil(alongDev(alongLo + band.alongIn));
  const lastPx = Math.floor(alongDev(alongHi - band.alongIn)) - 1;
  const base = { side, across, outer, inner, first, last };
  if (firstPx > lastPx) return { ...base, lines: [], noLines: 'the side has no straight part long enough for a sample line at this zoom' };
  const blocked = node.ports
    .filter((p) => p.side === SIDE_INDEX[side])
    .map((p) => {
      const a = nubAnchor(p.cell_x, p.cell_y, p.side);
      const c = across === 'x' ? a.y : a.x;
      return [alongDev(c - nubReach(p.role)) - 0.5, alongDev(c + nubReach(p.role)) + 0.5] as const;
    });
  const clearOfNubs: number[] = [];
  for (let px = firstPx; px <= lastPx; px++) if (!blocked.some(([b0, b1]) => px + 1 > b0 && px < b1)) clearOfNubs.push(px);
  if (clearOfNubs.length === 0) return { ...base, lines: [], covered: 'a port nub covers the whole straight part of the side' };
  const lineBox = (px: number) => (across === 'x' ? { x0: first, y0: px, x1: last, y1: px } : { x0: px, y0: first, x1: px, y1: last });
  const clearOfPlugs = clearOfNubs.filter((px) => {
    const b = lineBox(px);
    return maskHit(plugs, b.x0, b.y0, b.x1, b.y1) === undefined;
  });
  if (clearOfPlugs.length === 0) return { ...base, lines: [], covered: 'a port nub or a docked belt plug covers the whole straight part of the side' };
  return { ...base, lines: band.every ? clearOfPlugs : spread(clearOfPlugs, LINES_PER_SIDE) };
}

/** The pixels of each line of a ring band that is on the image and off every mask, outside first, and why the rest were skipped. */
function ringBandPixels(image: DecodedImage, band: RingBand, masks: readonly MaskRect[]): { lines: { at: number; pixels: Rgb[] }[]; skips: Map<string, number> } {
  const skips = new Map<string, number>();
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1);
  const lines: { at: number; pixels: Rgb[] }[] = [];
  const outsideFirst = band.outer < band.inner;
  for (const line of band.lines) {
    const xy = (k: number) => (band.across === 'x' ? { x: k, y: line } : { x: line, y: k });
    const a = xy(band.first);
    const b = xy(band.last);
    if (Math.min(a.x, a.y) < 0 || b.x >= image.width || b.y >= image.height) {
      skip('the line runs off the capture');
      continue;
    }
    const hit = maskHit(masks, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
    if (hit !== undefined) {
      skip(`the line crosses ${hit.what}`);
      continue;
    }
    const pixels: Rgb[] = [];
    for (let k = band.first; k <= band.last; k++) {
      const p = xy(k);
      pixels.push(pixelAt(image, p.x, p.y));
    }
    if (!outsideFirst) pixels.reverse();
    lines.push({ at: line, pixels });
  }
  return { lines, skips };
}

/**
 * A side's median core, fringe and effective width over the inked lines that read, its gaps (lines
 * read with no ring on them) and its thinnest inked line, or why no line read. A side with every
 * line a gap reads core 0.
 */
function sideOf(
  band: RingBand,
  readings: readonly { core: number; fringe: number; effective: number; inked: boolean }[],
  skips: Map<string, number>,
): RingSideResult {
  if (band.covered !== undefined) return { measured: false, covered: true, reason: band.covered };
  if (band.lines.length === 0) return { measured: false, reason: band.noLines ?? 'no sample line' };
  if (readings.length === 0) return { measured: false, reason: `all ${band.lines.length} sample lines skipped: ${skipText(skips)}` };
  const inked = readings.filter((r) => r.inked);
  const of = (f: (r: (typeof inked)[number]) => number) => (inked.length === 0 ? 0 : median(inked.map(f)));
  return {
    measured: true,
    core: of((r) => r.core),
    fringe: of((r) => r.fringe),
    effective: of((r) => r.effective),
    lines: readings.length,
    skipped: band.lines.length - readings.length,
    gaps: readings.length - inked.length,
    minCore: inked.length === 0 ? 0 : Math.min(...inked.map((r) => r.core)),
    minEffective: inked.length === 0 ? 0 : round3(Math.min(...inked.map((r) => r.effective))),
  };
}

/** The hover ring or the selection outline of one machine, side by side. */
export interface OverlaySidesRow {
  subject: 'hover' | 'selection';
  nodeId: number;
  /** Device px per world px in the capture. */
  quantum: number;
  sides: Record<SideName, RingSideResult>;
}

export type RotateRingResult =
  | { measured: true; rays: number; skipped: number; gaps: number; minCore: number; minEffective: number }
  | { measured: false; reason: string };

/** The rotate handle's ring of the selected machine. */
export interface RotateRingRow {
  subject: 'rotate';
  nodeId: number;
  ring: RotateRingResult;
}

export type OverlayRingRow = OverlaySidesRow | RotateRingRow;

/** The rotate handle's centre in world px for a machine with this box: 6 px out past the selection's top-right corner. */
export function rotateHandleCentreOf(box: { x1: number; y0: number }): { x: number; y: number } {
  return { x: box.x1 - INSET + HANDLE_OFFSET, y: box.y0 + INSET - HANDLE_OFFSET };
}

/** The rotate ring's centre in device px, its band's inner and outer radius, and how far its rays reach. */
function rotateGeometry(facts: CaptureFacts, box: WorldBox) {
  const k = deviceScale(facts);
  const c = rotateHandleCentreOf(box);
  const centre = worldToDevice(facts, c.x, c.y);
  // The band as drawn today (1.5 world px, scaled) or at the curved-stroke floor, whichever is wider.
  const stroke = Math.max(ROTATE_STROKE * k, curvedW(ROTATE_STROKE, k));
  const ringIn = ROTATE_R * k - stroke / 2;
  const ringOut = ROTATE_R * k + stroke / 2;
  return { k, centre, ringIn, ringOut, reach: ringOut + Math.max(2, Math.round(k)) };
}

/** Read the rotate ring on `RING_RAYS` rays from its centre. */
function measureRotateRing(image: DecodedImage, facts: CaptureFacts, box: WorldBox, masks: readonly MaskRect[]): RotateRingResult {
  const accent = rgbOf(LOCKED_SKIN.palette.accents.build);
  const { centre: c, ringIn, ringOut, reach } = rotateGeometry(facts, box);
  const skips = new Map<string, number>();
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1);
  const rays: { gap: boolean; core: number; effective: number }[] = [];
  for (let i = 0; i < RING_RAYS; i++) {
    const th = (i * 2 * Math.PI) / RING_RAYS;
    const dx = Math.cos(th);
    const dy = Math.sin(th);
    const pix: { x: number; y: number; r: number }[] = [];
    const seen = new Set<number>();
    let offImage = false;
    for (let t = 0; t <= reach + 1e-9; t += 0.25) {
      const px = Math.floor(c.x + dx * t);
      const py = Math.floor(c.y + dy * t);
      if (px < 0 || py < 0 || px >= image.width || py >= image.height) {
        offImage = true;
        break;
      }
      const key = py * image.width + px;
      if (seen.has(key)) continue;
      seen.add(key);
      pix.push({ x: px, y: py, r: Math.hypot(px + 0.5 - c.x, py + 0.5 - c.y) });
    }
    if (offImage) {
      skip('the ray runs off the capture');
      continue;
    }
    const hit = masks.find((m) => pix.some((p) => p.x + 1 > m.x0 && p.x < m.x1 && p.y + 1 > m.y0 && p.y < m.y1));
    if (hit !== undefined) {
      skip(`the ray crosses ${hit.what}`);
      continue;
    }
    const cov = pix.map((p) => accentCoverage(pixelAt(image, p.x, p.y), ACCENT_FLOOR, accent));
    if (pix.some((p, j) => p.r > ringOut + 0.75 && cov[j].cov >= HOLE_FLOOR_MAX)) {
      skip('other build-accent ink sits on the ray beyond the ring');
      continue;
    }
    let inked = false;
    let core = 0;
    pix.forEach((p, j) => {
      if (p.r >= ringIn - 0.75 && p.r <= ringOut + 0.75) {
        if (cov[j].cov >= FRINGE_MIN) inked = true;
        if (cov[j].cov >= CORE_MIN) core++;
      }
    });
    // The line integral of the coverage across the ring window, bilinear between pixel centres, as
    // the fault ring's effective width is read.
    const covAt = (x: number, y: number) => {
      const px = Math.min(image.width - 1, Math.max(0, x));
      const py = Math.min(image.height - 1, Math.max(0, y));
      return accentCoverage(pixelAt(image, px, py), ACCENT_FLOOR, accent).cov;
    };
    let effective = 0;
    const step = 0.1;
    for (let t = Math.max(0, ringIn - 0.75); t <= ringOut + 0.75 + 1e-9; t += step) {
      const u = c.x + dx * t - 0.5;
      const v = c.y + dy * t - 0.5;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      const top = covAt(x0, y0) * (1 - fx) + covAt(x0 + 1, y0) * fx;
      const bottom = covAt(x0, y0 + 1) * (1 - fx) + covAt(x0 + 1, y0 + 1) * fx;
      effective += (top * (1 - fy) + bottom * fy) * step;
    }
    rays.push({ gap: !inked, core, effective });
  }
  if (rays.length === 0) return { measured: false, reason: `no ray could be read: ${skipText(skips)}` };
  return {
    measured: true,
    rays: rays.length,
    skipped: RING_RAYS - rays.length,
    gaps: rays.filter((r) => r.gap).length,
    minCore: Math.min(...rays.map((r) => r.core)),
    minEffective: round3(Math.min(...rays.map((r) => r.effective))),
  };
}

/** The corner ticks' length: 6 px on a one-cell box, 10 px when either side spans two cells or more (`overlay.ts` showSelection). */
function selectionTick(box: WorldBox): number {
  return Math.max(box.x1 - box.x0, box.y1 - box.y0) >= 2 * CELL ? 10 : 6;
}

/**
 * Measure the hover ring of `targets.hover` and the selection outline and rotate handle ring of
 * `targets.select`, one row each, hover first. A target the facts don't hold reads not measured.
 */
export function measureOverlayRings(image: DecodedImage, facts: CaptureFacts, targets: RingTargets, masks: readonly MaskRect[] = captureMasks(facts)): OverlayRingRow[] {
  const q = deviceScale(facts);
  const margin = sampleMargin(facts);
  const chassisIn = chassisBandInsetsPx(q).inner;
  const plugs = plugMasks(facts);
  const rows: OverlayRingRow[] = [];
  const allSides = (reason: string): Record<SideName, RingSideResult> => ({
    top: { measured: false, reason },
    right: { measured: false, reason },
    bottom: { measured: false, reason },
    left: { measured: false, reason },
  });
  if (targets.hover !== undefined) {
    const node = facts.nodes.find((n) => n.id === targets.hover);
    if (node === undefined) rows.push({ subject: 'hover', nodeId: targets.hover, quantum: q, sides: allSides(`machine ${targets.hover} is not in the scene`) });
    else if (node.cells.length !== 1) rows.push({ subject: 'hover', nodeId: node.id, quantum: q, sides: allSides(`the hovered machine spans ${node.cells.length} cells; its hover ring rings one`) });
    else {
      const box = cellsBox(node.cells);
      const sides = {} as Record<SideName, RingSideResult>;
      for (const side of SIDES) {
        // Each line starts on the device px the cell edge falls in (0.49 device px out, so an edge
        // on a whole pixel keeps its pixel), where the board's grid line sits. Below zoom 1 the
        // chassis inset is about one device px, and the ring can fill that pixel too: a line whose
        // outer end reads as ring ink is read again one px further out, so it starts on floor.
        const spec = { outerIn: -0.49 / q, innerIn: chassisIn, alongIn: INSET + OVERLAY_RADIUS, marginOut: 0, marginIn: margin, every: false };
        const band = ringBand(facts, node, box, side, spec, plugs);
        const { lines, skips } = ringBandPixels(image, band, masks);
        const wider = new Map(ringBandPixels(image, ringBand(facts, node, box, side, { ...spec, marginOut: 1 }, plugs), masks).lines.map((l) => [l.at, l.pixels]));
        const readings: { core: number; fringe: number; effective: number; inked: boolean }[] = [];
        for (const l of lines) {
          let r = readSampleLine(l.pixels);
          const out = wider.get(l.at);
          if (!r.ok && r.reason === FLOOR_DIFFERS && out !== undefined) r = readSampleLine(out);
          if (r.ok) readings.push({ ...r, inked: true });
          else skips.set(r.reason, (skips.get(r.reason) ?? 0) + 1);
        }
        sides[side] = sideOf(band, readings, skips);
      }
      rows.push({ subject: 'hover', nodeId: node.id, quantum: q, sides });
    }
  }
  if (targets.select !== undefined) {
    const node = facts.nodes.find((n) => n.id === targets.select);
    if (node === undefined || node.cells.length === 0) {
      rows.push({ subject: 'selection', nodeId: targets.select, quantum: q, sides: allSides(`machine ${targets.select} is not in the scene`) });
      rows.push({ subject: 'rotate', nodeId: targets.select, ring: { measured: false, reason: `machine ${targets.select} is not in the scene` } });
    } else {
      const box = cellsBox(node.cells);
      const accent = rgbOf(LOCKED_SKIN.palette.accents.build);
      const sides = {} as Record<SideName, RingSideResult>;
      for (const side of SIDES) {
        const band = ringBand(
          facts,
          node,
          box,
          side,
          { outerIn: 0, innerIn: chassisIn, alongIn: INSET + Math.max(OVERLAY_RADIUS, selectionTick(box)), marginOut: 0, marginIn: margin, every: false },
          plugs,
        );
        const { lines, skips } = ringBandPixels(image, band, masks);
        const readings: { core: number; fringe: number; effective: number; inked: boolean }[] = [];
        for (const l of lines) {
          const r = readAccentLine(l.pixels, accent);
          if (r.ok) readings.push(r);
          else skips.set(r.reason, (skips.get(r.reason) ?? 0) + 1);
        }
        sides[side] = sideOf(band, readings, skips);
      }
      rows.push({ subject: 'selection', nodeId: node.id, quantum: q, sides });
      rows.push({ subject: 'rotate', nodeId: node.id, ring: measureRotateRing(image, facts, box, masks) });
    }
  }
  return rows;
}

export type AlertSideResult =
  | { measured: true; core: number; fringe: number; effective: number; lines: number; skipped: number; gaps: number; minCore: number; minEffective: number }
  | { measured: false; reason: string; covered?: true };

/** One faulted machine's alert ring, side by side. */
export interface AlertRingRow {
  nodeId: number;
  quantum: number;
  /** The strongest raw fault-accent coverage read on any line (the drawn alpha where a pixel is fully covered), or null with nothing read. */
  alpha: number | null;
  /** The alpha the pinned clock draws the ring at, which coverage is read against. */
  drawnAlpha: number;
  sides: Record<SideName, AlertSideResult>;
}

/**
 * Measure a faulted machine's alert ring: on each side, a sample line at every device px along the
 * box edge, clear of the port nubs and belt plugs, read across the ring band (`alertRingBandPx`, 2 to
 * 4 world px outside the box at zoom 1) by fault-accent coverage scaled by `alpha`.
 */
export function measureAlertRing(
  image: DecodedImage,
  facts: CaptureFacts,
  node: CaptureNode,
  opts: { alpha?: number; masks?: readonly MaskRect[] } = {},
): AlertRingRow {
  const q = deviceScale(facts);
  const alpha = opts.alpha ?? ALERT_PEAK_ALPHA;
  const masks = opts.masks ?? captureMasks(facts);
  const margin = sampleMargin(facts);
  const accent = rgbOf(LOCKED_SKIN.palette.accents.fault);
  const ringPx = alertRingBandPx(LOCKED_SKIN);
  const plugs = plugMasks(facts);
  const box = cellsBox(node.cells);
  const read = SIDES.map((side) => {
    const band = ringBand(facts, node, box, side, { outerIn: -ringPx.outer, innerIn: -ringPx.inner, alongIn: 0, marginOut: margin, marginIn: margin, every: true }, plugs);
    return { side, band, ...ringBandPixels(image, band, masks) };
  });
  const peaks = read.flatMap((r) => r.lines.map((l) => Math.max(...l.pixels.map((p) => accentCoverage(p, ACCENT_FLOOR, accent).cov))));
  const maxPeak = peaks.length === 0 ? null : Math.max(...peaks);
  const faint = maxPeak !== null && maxPeak < ALERT_ALPHA_MIN_SHARE * alpha;
  const sides = {} as Record<SideName, AlertSideResult>;
  for (const { side, band, lines, skips } of read) {
    if (band.covered !== undefined) {
      sides[side] = { measured: false, covered: true, reason: band.covered };
      continue;
    }
    if (band.lines.length === 0) {
      sides[side] = { measured: false, reason: band.noLines ?? 'no sample line' };
      continue;
    }
    if (faint) {
      sides[side] = { measured: false, reason: `the ring reads at most alpha ${round3(maxPeak as number)}, under ${ALERT_ALPHA_MIN_SHARE} of the ${round3(alpha)} the pinned clock draws it at` };
      continue;
    }
    const inked: { core: number; fringe: number; effective: number }[] = [];
    let gaps = 0;
    for (const l of lines) {
      const r = readAccentLine(l.pixels, accent, alpha);
      if (!r.ok) skips.set(r.reason, (skips.get(r.reason) ?? 0) + 1);
      else if (!r.inked) gaps++;
      else inked.push(r);
    }
    const readable = inked.length + gaps;
    if (readable === 0) {
      sides[side] = { measured: false, reason: `all ${band.lines.length} sample lines skipped: ${skipText(skips)}` };
      continue;
    }
    const of = (f: (r: (typeof inked)[number]) => number) => (inked.length === 0 ? 0 : median(inked.map(f)));
    sides[side] = {
      measured: true,
      core: of((r) => r.core),
      fringe: of((r) => r.fringe),
      effective: round3(of((r) => r.effective)),
      lines: readable,
      skipped: band.lines.length - readable,
      gaps,
      minCore: inked.length === 0 ? 0 : Math.min(...inked.map((r) => r.core)),
      minEffective: inked.length === 0 ? 0 : round3(Math.min(...inked.map((r) => r.effective))),
    };
  }
  return { nodeId: node.id, quantum: q, alpha: maxPeak === null ? null : round3(maxPeak), drawnAlpha: alpha, sides };
}

/** The rows' side values, in `SIDES` order, as `top 4, right 3` for an explain line. */
function sideList(values: readonly { side: SideName; v: number }[]): string {
  return values.map(({ side, v }) => `${side} ${round3(v)}`).join(', ');
}

/**
 * Hold measured sides equal at the table width: with antialiasing as shipped each core inside
 * `[lo, hi]` and all four the same; with it on each effective width inside the range widened by
 * `AA_ON_TOLERANCE` and spread by no more than it. `add` gets one call per offending side.
 */
function gradeRingSides(
  measured: readonly { side: SideName; core: number; effective: number }[],
  want: { lo: number; hi: number; what: string },
  antialiased: boolean,
  add: (side: SideName, text: string) => void,
): void {
  if (measured.length === 0) return;
  const range = want.lo === want.hi ? `${want.lo}` : `${want.lo} to ${want.hi}`;
  if (!antialiased) {
    for (const s of measured) if (s.core < want.lo || s.core > want.hi) add(s.side, `core ${s.core}, off ${want.what} (${range})`);
    if (measured.length > 1) {
      for (const { side, v } of oddSides(measured.map((s) => ({ side: s.side, v: s.core })))) {
        add(side, `core ${v} against the other sides (${sideList(measured.map((s) => ({ side: s.side, v: s.core })))})`);
      }
    }
    return;
  }
  for (const s of measured) {
    if (s.effective < want.lo - AA_ON_TOLERANCE - 1e-9 || s.effective > want.hi + AA_ON_TOLERANCE + 1e-9) add(s.side, `effective width ${round3(s.effective)}, off ${want.what} (${range})`);
  }
  const eff = measured.map((s) => s.effective);
  const spreadPx = Math.max(...eff) - Math.min(...eff);
  if (spreadPx > AA_ON_TOLERANCE + 1e-9) {
    const mid = median(eff);
    for (const s of measured) {
      if (Math.abs(s.effective - mid) > AA_ON_TOLERANCE / 2) add(s.side, `effective widths spread ${round3(spreadPx)} px, over ${AA_ON_TOLERANCE} (${sideList(measured.map((x) => ({ side: x.side, v: x.effective })))})`);
    }
  }
}

/**
 * Grade the overlay-rings property. At every rings zoom (`RINGS_ZOOMS`) each side of the hover ring
 * and the selection outline that isn't covered must be measured and the ring must show on every
 * line: the selection must have no gap and be at least one device px on every inked line (a core
 * with antialiasing as shipped, an effective width with it on), and the hover ring, read merged
 * with the chassis outline it touches, must add at least one device px past the chassis outline's
 * `W` on every line. At zoom 1 and the two boot zooms (`ringSidesPromisedAt`) the sides are also
 * held side by side: each must read the table width (the hover ring's merged run: the chassis
 * outline's `W` plus 1 up to plus the ring's `W(1, q)`; the selection: `W(2, q)`), match the other
 * sides, and carry no fringe. At every rings zoom the rotate handle's ring must have no gap and be
 * at least one device px on every ray. Keys: `hover:<id>:<side>`, `selection:<id>:<side>`,
 * `rotate:<id>`.
 */
export function gradeOverlayRings(rows: readonly OverlayRingRow[], cell: CaptureCell, antialiased: boolean): Grade {
  const off = offenderList();
  const sidesHeld = ringSidesPromisedAt(cell.zoom);
  for (const row of rows) {
    if (row.subject === 'rotate') {
      const key = `rotate:${row.nodeId}`;
      const who = `machine ${row.nodeId}'s rotate handle ring`;
      const r = row.ring;
      if (!r.measured) {
        off.add(key, 'unmeasured', `${who}: not measured (${r.reason})`);
        continue;
      }
      if (r.gaps > 0) off.add(key, 'gap', `${who}: a gap in the ring on ${r.gaps} of ${r.rays} rays`);
      if (!antialiased && r.minCore < 1) off.add(key, 'floor', `${who}: radial core ${r.minCore} device px on some ray, under 1`);
      if (antialiased && r.minEffective < 1) off.add(key, 'floor', `${who}: effective width ${r.minEffective} device px on some ray, under 1`);
      continue;
    }
    const prefix = `${row.subject}:${row.nodeId}`;
    const who = row.subject === 'hover' ? `machine ${row.nodeId}'s hover ring with its chassis` : `machine ${row.nodeId}'s selection outline`;
    const chassisW = chassisOutlineW(row.quantum);
    const measured: { side: SideName; core: number; fringe: number; effective: number }[] = [];
    let covered = 0;
    for (const side of SIDES) {
      const key = `${prefix}:${side}`;
      const s = row.sides[side];
      if (!s.measured && 'covered' in s) {
        covered++;
        continue;
      }
      if (!s.measured) {
        off.add(key, 'unmeasured', `${who} ${side}: not measured (${s.reason})`);
        continue;
      }
      if (row.subject === 'hover') {
        // Merged with the chassis, the hover ring is the run past the chassis outline's W: a line
        // that reads no wider than that has no hover ring on it.
        const floor = chassisW + 1;
        if (!antialiased && s.minCore < floor) off.add(key, 'floor', `${who} ${side}: core ${s.minCore} device px on some line, under the chassis outline's ${chassisW} plus the ring's 1`);
        if (antialiased && s.minEffective < floor - AA_ON_TOLERANCE - 1e-9) off.add(key, 'floor', `${who} ${side}: effective width ${s.minEffective} device px on some line, under the chassis outline's ${chassisW} plus the ring's 1`);
      } else {
        if (s.gaps > 0) off.add(key, 'gap', `${who} ${side}: a gap, no outline on ${s.gaps} of ${s.lines} lines along the side`);
        if (!antialiased && s.gaps < s.lines && s.minCore < 1) off.add(key, 'floor', `${who} ${side}: core ${s.minCore} device px on some line, under 1`);
        if (antialiased && s.gaps < s.lines && s.minEffective < 1 - 1e-9) off.add(key, 'floor', `${who} ${side}: effective width ${s.minEffective} device px on some line, under 1`);
      }
      if (s.gaps < s.lines) measured.push({ side, core: s.core, fringe: s.fringe, effective: s.effective });
    }
    if (covered === SIDES.length) {
      off.add(`${prefix}:covered`, 'unmeasured', `${who}: every side is covered by a port nub or a belt plug, so nothing was read`);
      continue;
    }
    if (!sidesHeld) continue;
    const want =
      row.subject === 'hover'
        ? { lo: chassisW + 1, hi: chassisW + W(HOVER_STROKE, row.quantum), what: `the chassis outline's ${chassisW} plus 1 to plus the hover ring's ${W(HOVER_STROKE, row.quantum)}` }
        : { lo: W(SELECTION_STROKE, row.quantum), hi: W(SELECTION_STROKE, row.quantum), what: 'the table width' };
    gradeRingSides(measured, want, antialiased, (side, text) => off.add(`${prefix}:${side}`, 'width', `${who} ${side}: ${text} at quantum ${round3(row.quantum)}`));
    for (const s of measured) {
      if (s.fringe !== 0) off.add(`${prefix}:${s.side}`, 'fringe', `${who} ${s.side}: grey fringe at zoom ${zoomId(cell.zoom)} (fringe ${sideList(measured.map((x) => ({ side: x.side, v: x.fringe })))})`);
    }
  }
  const offenders = off.list();
  return gradeOf(`overlay rings at ${cellLabel(cell)} (live antialias ${antialiased}): ${rows.length} rings, ${offenders.length} offenders`, offenders);
}

/**
 * Grade the alert-ring property. At every rings zoom each side that isn't covered must be measured,
 * have no gap along it, and be at least one device px on every line (a core with antialiasing as
 * shipped, an effective width with it on, less `ALERT_BLEND_ROUNDING`). At zoom 1 and the two boot zooms its sides must also read
 * the table width `W(2u, q)` and match each other. Keys: `<id>:alert-<side>`.
 */
export function gradeAlertRing(rows: readonly AlertRingRow[], cell: CaptureCell, antialiased: boolean): Grade {
  const off = offenderList();
  const sidesHeld = ringSidesPromisedAt(cell.zoom);
  for (const row of rows) {
    const who = `machine ${row.nodeId}'s alert ring`;
    const measured: { side: SideName; core: number; effective: number }[] = [];
    for (const side of SIDES) {
      const key = `${row.nodeId}:alert-${side}`;
      const s = row.sides[side];
      if (!s.measured) {
        if (s.covered !== true) off.add(key, 'unmeasured', `${who} ${side}: not measured (${s.reason})`);
        continue;
      }
      if (s.gaps > 0) off.add(key, 'gap', `${who} ${side}: a gap, no ring on ${s.gaps} of ${s.lines} lines along the side`);
      if (!antialiased && s.minCore < 1) off.add(key, 'floor', `${who} ${side}: core ${s.minCore} device px on some line, under 1`);
      if (antialiased && s.minEffective < 1 - ALERT_BLEND_ROUNDING) off.add(key, 'floor', `${who} ${side}: effective width ${s.minEffective} device px on some line, under 1`);
      if (s.gaps < s.lines) measured.push({ side, core: s.core, effective: s.effective });
    }
    if (!sidesHeld) continue;
    const w = W(LOCKED_SKIN.strokeDetail * U_TO_PX, row.quantum);
    gradeRingSides(measured, { lo: w, hi: w, what: 'the table width' }, antialiased, (side, text) => off.add(`${row.nodeId}:alert-${side}`, 'width', `${who} ${side}: ${text} at quantum ${round3(row.quantum)}`));
  }
  const offenders = off.list();
  return gradeOf(`alert rings at ${cellLabel(cell)} (live antialias ${antialiased}): ${rows.length} rings, ${offenders.length} offenders`, offenders);
}

// ---------------------------------------------------------------------------
// One tile, every property; one cell, any property
// ---------------------------------------------------------------------------

/** Each bare fault port in the scene: a port a belt plugs into is covered by its cap, which `cap-in-cell` grades. */
function bareFaultPorts(facts: CaptureFacts): { node: CaptureNode; port: CapturePort }[] {
  const plugged = new Set<string>();
  for (const belt of facts.belts) {
    for (const m of beltEndMarks(facts, belt)) {
      if (m.mark !== 'cap' || m.role !== PORT_ROLE.FAULT || m.anchor === undefined) continue;
      plugged.add(`${m.anchor.x},${m.anchor.y}`);
    }
  }
  const out: { node: CaptureNode; port: CapturePort }[] = [];
  for (const node of [...facts.nodes].sort((a, b) => a.id - b.id)) {
    if (node.isLabel || node.cells.length === 0) continue;
    for (const port of node.ports) {
      if (port.role !== PORT_ROLE.FAULT) continue;
      const a = nubAnchor(port.cell_x, port.cell_y, port.side);
      if (!plugged.has(`${a.x},${a.y}`)) out.push({ node, port });
    }
  }
  return out;
}

/** Fault rings are drawn by the machine layer, so only where machines draw as vectors. */
function ringsDrawn(facts: CaptureFacts): boolean {
  return machinesDrawnAsVectors(facts.camera.scale);
}

/**
 * Every subject the scene holds for each property, whether or not this capture can read it. The
 * ring properties' subjects are the rings pass's targets (`rings`), named by what the capture set
 * out to show rather than by what was drawn, so a ring the app failed to draw is still graded; a
 * capture with no targets (the board and items passes) has none.
 */
export function subjectsOf(facts: CaptureFacts, rings?: RingTargets): Record<PropertyId, string[]> {
  const nodes = [...facts.nodes].sort((a, b) => a.id - b.id);
  const belts = [...facts.belts].sort((a, b) => a.id - b.id);
  const straightTiles = (b: CaptureBelt) => b.tiles.map((t, n) => ('Straight' in t.kind ? n : -1)).filter((n) => n >= 0);
  return {
    'outline-sides': sceneMachines(facts).map((m) => String(m.nodeId)),
    'glyph-strokes': nodes.filter((n) => !n.isLabel && n.glyph?.subject === 'factory').map((n) => String(n.id)),
    'fault-ring': ringsDrawn(facts) ? bareFaultPorts(facts).map(({ node, port }) => `${node.id}:fault-${port.index}`) : [],
    'belt-dash': belts.flatMap((b) => straightTiles(b).filter((n) => !dashHiddenByOwnPlug(facts, b, n)).map((n) => `${b.id}:tile-${n}`)),
    'rail-vs-outline': belts.filter((b) => straightTiles(b).length > 0).map((b) => `${b.id}:rail`),
    'cap-in-cell': belts.flatMap((b) => beltEndMarks(facts, b).map((m) => `${b.id}:collar-${m.n}`)),
    'belt-band': belts.flatMap((b) => straightTiles(b).filter((n) => !bandHiddenByOwnPlug(facts, b, n)).map((n) => `${b.id}:band-${n}`)),
    'dot-in-cell': (() => {
      const masks = dotMasks(facts);
      return facts.itemDots.flatMap((d, i) => (dotMaskHit(facts, d, masks) === undefined ? [`dot-${i}`] : []));
    })(),
    'overlay-rings':
      rings === undefined
        ? []
        : [
            ...(rings.hover !== undefined ? [`hover:${rings.hover}`] : []),
            ...(rings.select !== undefined ? [`selection:${rings.select}`, `rotate:${rings.select}`] : []),
          ],
    'alert-ring': rings?.fault !== undefined && ringsDrawn(facts) ? [`${rings.fault}:alert`] : [],
  };
}

/**
 * Measure every property in one capture. Each subject is measured only when its whole sampling
 * area lies on the canvas and off every chrome panel; one that isn't is left for another tile, and
 * the grade counts a subject no tile measured as an offender. `rings` names the rings pass's
 * targets; without it the ring properties have no subjects.
 */
export function measureTileProperties(image: DecodedImage, facts: CaptureFacts, rings?: RingTargets): TileRecord {
  const masks = captureMasks(facts);
  const withPlugs = [...masks, ...plugMasks(facts)];
  const withCaps = [...masks, ...plugMasks(facts, undefined, false)];
  const subjects = subjectsOf(facts, rings);
  const outlines = measureTile(image, facts);
  const clear = (box: DeviceBox) => deviceBoxClear(facts, image, box);
  const want = (property: PropertyId) => new Set(subjects[property]);

  const glyphSubjects = want('glyph-strokes');
  const glyphs = facts.nodes
    .filter((n) => glyphSubjects.has(String(n.id)) && outlineClearOfChrome(facts, n, image))
    .sort((a, b) => a.id - b.id)
    .flatMap((n) => measureGlyphStrokes(image, facts, n, masks));

  const ringSubjects = want('fault-ring');
  const faultRings = ringsDrawn(facts)
    ? bareFaultPorts(facts)
        .filter(({ node, port }) => {
          if (!ringSubjects.has(`${node.id}:fault-${port.index}`)) return false;
          const g = ringGeometry(facts, node, port);
          const r = g.reach + 1;
          return clear({ x0: g.centre.x - r, y0: g.centre.y - r, x1: g.centre.x + r, y1: g.centre.y + r });
        })
        .map(({ node, port }) => measureFaultRing(image, facts, node, port, masks))
    : [];

  const dashSubjects = want('belt-dash');
  const belts = [...facts.belts].sort((a, b) => a.id - b.id);
  const tileClear = (b: CaptureBelt, n: number) => clear(cellBox(facts, b.tiles[n].cell_x, b.tiles[n].cell_y));
  const dashes = belts.flatMap((b) => measureBeltDash(image, facts, b, withPlugs, (n) => dashSubjects.has(`${b.id}:tile-${n}`) && tileClear(b, n)));

  const bandSubjects = want('belt-band');
  const bands = belts.flatMap((b) => measureBeltBand(image, facts, b, withPlugs, (n) => bandSubjects.has(`${b.id}:band-${n}`) && tileClear(b, n)));

  const outlineWidth = outlineWidthOf(outlines);
  const rails = belts
    .filter((b) => b.tiles.some((t, n) => 'Straight' in t.kind && tileClear(b, n)))
    .map((b) => measureRailWidth(image, facts, b, outlineWidth, withCaps, (n) => tileClear(b, n)));

  const caps = belts.flatMap((b) => {
    const marks = new Map(beltEndMarks(facts, b).map((m) => [m.n, m]));
    return measureCapWidth(image, facts, b, masks, (n) => {
      const m = marks.get(n);
      if (m === undefined || !clear(capScanBox(facts, m))) return false;
      const band = capBandBox(facts, b, m);
      return band === null || clear(band);
    });
  });

  const dotSubjects = want('dot-in-cell');
  const q = deviceScale(facts);
  const dots: DotRow[] = facts.itemDots.flatMap((d, i) =>
    dotSubjects.has(`dot-${i}`) && clear(dotScanBox(facts, d))
      ? [{ dot: i, x: d.x, y: d.y, cellPx: round3(CELL * q), tablePx: markerBoundPx(q), width: measureDotWidth(image, facts, d) }]
      : [],
  );

  // The ring targets, each measured only where its whole reading area is on the canvas and off every
  // chrome panel: a side band's box with the sample margin around it, or the rotate ring's rays. The
  // floating overlays are left out of this test: the delete control rides beside the selection in
  // every tile, so no tile would hold the selection clear of it. A sample line that crosses it is
  // still skipped by the masks.
  const margin = sampleMargin(facts);
  const panelClear = (box: DeviceBox) => deviceBoxClear({ ...facts, overlays: [] }, image, box);
  const boxClear = (b: WorldBox, outWorld: number) => {
    const a = worldToDevice(facts, b.x0 - outWorld, b.y0 - outWorld);
    const z = worldToDevice(facts, b.x1 + outWorld, b.y1 + outWorld);
    return panelClear({ x0: a.x - margin - 1, y0: a.y - margin - 1, x1: z.x + margin + 1, y1: z.y + margin + 1 });
  };
  const overlayRows: OverlayRingRow[] = [];
  const nodeOf = (id: number | undefined) => (id === undefined ? undefined : facts.nodes.find((n) => n.id === id && n.cells.length > 0));
  const hoverNode = nodeOf(rings?.hover);
  if (rings?.hover !== undefined && subjects['overlay-rings'].includes(`hover:${rings.hover}`) && (hoverNode === undefined || boxClear(cellsBox(hoverNode.cells), 0))) {
    overlayRows.push(...measureOverlayRings(image, facts, { hover: rings.hover }, masks));
  }
  const selectNode = nodeOf(rings?.select);
  if (rings?.select !== undefined) {
    const picked = selectNode === undefined ? [] : measureOverlayRings(image, facts, { select: rings.select }, masks);
    if (selectNode === undefined || boxClear(cellsBox(selectNode.cells), 0)) overlayRows.push(...picked.filter((r) => r.subject === 'selection'));
    if (selectNode !== undefined) {
      const g = rotateGeometry(facts, cellsBox(selectNode.cells));
      const r = g.reach + 1;
      if (panelClear({ x0: g.centre.x - r, y0: g.centre.y - r, x1: g.centre.x + r, y1: g.centre.y + r })) overlayRows.push(...picked.filter((x) => x.subject === 'rotate'));
    }
  }
  const faultNode = nodeOf(rings?.fault);
  const alertRows: AlertRingRow[] =
    faultNode !== undefined && subjects['alert-ring'].length > 0 && boxClear(cellsBox(faultNode.cells), alertRingBandPx(LOCKED_SKIN).outer)
      ? [measureAlertRing(image, facts, faultNode, { alpha: rings?.faultAlpha, masks })]
      : [];

  return {
    scene: sceneMachines(facts),
    gl: facts.gl,
    subjects,
    measurements: {
      'outline-sides': outlines,
      'glyph-strokes': glyphs,
      'fault-ring': faultRings,
      'belt-dash': dashes,
      'rail-vs-outline': rails,
      'cap-in-cell': caps,
      'belt-band': bands,
      'dot-in-cell': dots,
      'overlay-rings': overlayRows,
      'alert-ring': alertRows,
    },
  };
}

/** What a cell with no subject for the property is missing, for the `no-subjects` offender. */
const NO_SUBJECT: Record<PropertyId, string> = {
  'outline-sides': 'no machine with an outline',
  'glyph-strokes': 'no Factory glyph',
  'fault-ring': 'no bare fault port',
  'belt-dash': 'no straight belt tile',
  'rail-vs-outline': 'no belt rail',
  'cap-in-cell': 'no belt end cap or collar',
  'belt-band': 'no straight belt tile',
  'dot-in-cell': 'no item dot clear of machines, labels, cables, alert rings and belt end plugs',
  'overlay-rings': 'no hovered or selected machine',
  'alert-ring': 'no faulted machine drawn with its alert ring',
};

/** A measured row of any property but `outline-sides`. */
type GradedRow = GlyphLegRow | FaultRingRow | BeltDashRow | RailRow | CapRow | BeltBandRow | DotRow | OverlayRingRow | AlertRingRow;

/** The subject a measured row belongs to. */
function rowSubject(property: Exclude<PropertyId, 'outline-sides'>, row: GradedRow): string {
  switch (property) {
    case 'glyph-strokes':
      return String((row as GlyphLegRow).nodeId);
    case 'fault-ring':
      return `${(row as FaultRingRow).nodeId}:fault-${(row as FaultRingRow).port}`;
    case 'belt-dash':
      return `${(row as BeltDashRow).beltId}:tile-${(row as BeltDashRow).tile}`;
    case 'rail-vs-outline':
      return `${(row as RailRow).beltId}:rail`;
    case 'cap-in-cell':
      return `${(row as CapRow).beltId}:collar-${(row as CapRow).n}`;
    case 'belt-band':
      return `${(row as BeltBandRow).beltId}:band-${(row as BeltBandRow).tile}`;
    case 'dot-in-cell':
      return `dot-${(row as DotRow).dot}`;
    case 'overlay-rings':
      return `${(row as OverlayRingRow).subject}:${(row as OverlayRingRow).nodeId}`;
    case 'alert-ring':
      return `${(row as AlertRingRow).nodeId}:alert`;
  }
}

/**
 * Whether the tiles' live WebGL contexts drew with antialiasing: the one `gl.antialias` value every
 * tile reported. A string says why there is no such value (a tile that read none, or tiles that
 * disagree), and the caller grades nothing.
 */
export function liveAntialias(tiles: readonly Pick<TileRecord, 'gl'>[]): boolean | string {
  if (tiles.length === 0) return 'there is no tile to read the live antialiasing from';
  const seen = [...new Set(tiles.map((t) => t.gl?.antialias ?? null))];
  if (seen.length === 1 && typeof seen[0] === 'boolean') return seen[0];
  return `its ${tiles.length} tiles' WebGL contexts report antialias ${seen.map(String).join(' and ')}, not one true or false`;
}

/**
 * Grade one property over one cell's tiles: the dispatch every grading test hands to
 * `runGradeCell`. It first counts the cell's subjects for the property over all its tiles (for
 * `rail-vs-outline`, rails together with at least one machine outline). With none it returns one
 * unmeasured `no-subjects` offender before any rule runs, so a cell can't pass by finding nothing
 * to grade. Otherwise each subject is graded from the first tile that measured it, and a subject
 * no tile measured is an unmeasured `<subject>:never-clear` offender.
 *
 * The rule each width is graded by follows the `antialias` attribute every tile's live WebGL
 * context reported, not the cell's `aa` label (`liveAntialias`). When the tiles don't all report
 * the same true or false, the cell returns one unmeasured `antialias-unknown` offender: no rule
 * can be chosen, so nothing is graded.
 */
export function gradeCell(property: PropertyId, cell: CaptureCell, tiles: readonly TileRecord[]): Grade {
  const union = (p: PropertyId) => {
    const seen = new Set<string>();
    for (const t of tiles) for (const s of t.subjects?.[p] ?? []) seen.add(s);
    return [...seen];
  };
  const subjects = union(property);
  const missing = subjects.length === 0 ? NO_SUBJECT[property] : property === 'rail-vs-outline' && union('outline-sides').length === 0 ? 'no machine outline to compare a rail with' : null;
  if (missing !== null) {
    const text = `${property} at ${cellLabel(cell)}: ${missing} in any of its ${tiles.length} tiles, so this cell has nothing to grade`;
    return { offenders: [{ key: 'no-subjects', unmeasured: true, kinds: ['unmeasured'], text }], explain: text };
  }
  const live = liveAntialias(tiles);
  if (typeof live === 'string') {
    const text = `${property} at ${cellLabel(cell)}: ${live}, so no rule can be chosen and nothing is graded`;
    return { offenders: [{ key: 'antialias-unknown', unmeasured: true, kinds: ['unmeasured'], text }], explain: text };
  }
  if (property === 'outline-sides') {
    const { outlines, neverClear } = outlinesForCell(tiles.map((t) => ({ scene: t.scene, outlines: t.measurements['outline-sides'] })));
    return gradeOutlineSides(outlines, cell, live, neverClear);
  }
  const picked: GradedRow[] = [];
  const neverClear: Offender[] = [];
  for (const subject of subjects) {
    let rows: GradedRow[] = [];
    for (const t of tiles) {
      const here = (t.measurements[property] as GradedRow[]).filter((r) => rowSubject(property, r) === subject);
      if (here.length === 0) continue;
      // A rail is compared with the outline of its own capture: prefer a tile that measured both.
      if (property === 'rail-vs-outline' && rows.length === 0) rows = here;
      if (property !== 'rail-vs-outline' || here.every((r) => (r as RailRow).rail.measured && (r as RailRow).outline.measured)) {
        rows = here;
        break;
      }
    }
    if (rows.length === 0) neverClear.push({ key: `${subject}:never-clear`, unmeasured: true, kinds: ['unmeasured'], text: `${subject}: never clear of chrome (no tile held its whole sampling area on the canvas)` });
    else picked.push(...rows);
  }
  const graded =
    property === 'glyph-strokes'
      ? gradeGlyphStrokes(picked as GlyphLegRow[], cell, live)
      : property === 'fault-ring'
        ? gradeFaultRing(picked as FaultRingRow[], cell, live)
        : property === 'belt-dash'
          ? gradeBeltDash(picked as BeltDashRow[], cell, live)
          : property === 'rail-vs-outline'
            ? gradeRailVsOutline(picked as RailRow[], cell)
            : property === 'cap-in-cell'
              ? gradeCapInCell(picked as CapRow[], cell)
              : property === 'dot-in-cell'
                ? gradeDotInCell(picked as DotRow[], cell)
                : property === 'overlay-rings'
                  ? gradeOverlayRings(picked as OverlayRingRow[], cell, live)
                  : property === 'alert-ring'
                    ? gradeAlertRing(picked as AlertRingRow[], cell, live)
                    : gradeBeltBand(picked as BeltBandRow[], cell);
  if (neverClear.length === 0) return graded;
  return { offenders: [...graded.offenders, ...neverClear], explain: `${graded.explain}\n  ${neverClear.map((o) => o.text).join('\n  ')}` };
}
