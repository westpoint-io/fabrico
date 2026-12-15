// The size table: how wide every drawn line and how big every marker is, at any zoom and
// any screen pixel ratio, in one place.
//
// Each layer used to work out its own sizes with its own rule. This module holds the rules
// and the per-element entries, and the layers and the capture set's measurer read them from
// here, so a width is stated once.
//
// THIS FILE IMPORTS NOTHING FROM PIXI AND NOTHING FROM THE DOM. The capture measurer runs in
// Node and vitest runs with no GL context, and both import this module. The native numbers it
// reads come from plain value modules (`shared/geometry.ts`, the locked skin), and nothing
// here is imported from `render/layers/`, so the layers can import it with no cycle.
//
// THE QUANTUM. `q` is device pixels per world pixel: the renderer resolution (the screen's
// pixel ratio) times the camera zoom. Every value here is read from the camera and the
// renderer and flows one way, into drawing. None of it is written into the camera, a
// GridCommand, the scene or the scene tick.
//
// ROUNDING. Every rule uses `Math.round`, so halves round up (`W(3, 0.5)` is 2). Where an odd
// width is split around a centre, one side gets `floor(W / 2)` and the other the rest, never
// `Math.round` of a negative half, because `Math.round(-7.5)` is -7 while `Math.round(7.5)` is 8.

import { BELT_GEOM, CELL, INSET } from '../../shared/geometry';
import { NUB_RING_R, NUB_RING_STROKE, NUB_STROKE } from '../protocol/ports';
import { CABLE_WIDTH } from './cableGeometry';
import { LOCKED_SKIN } from './synth/skins/locked';

/** The authoring grid: `u` per cell. Machine art and the style rules are written in `u`. */
export const U_PER_CELL = 32;

/**
 * `u` to world px, derived from `CELL / U_PER_CELL`. At the shipped `CELL = 32` this is
 * exactly 1, and it is written out so nothing relies on the two numbers being equal.
 */
export const U_TO_PX = CELL / U_PER_CELL;

/**
 * Round a world coordinate onto the whole-device-pixel grid at quantum `q`. A quantum that
 * is not above 0 returns the value unchanged, so a camera-init transient can't produce NaN.
 */
export function snapToDevicePixel(v: number, q: number): number {
  if (!(q > 0)) return v;
  return Math.round(v * q) / q;
}

/**
 * Where a straight stroke `widthPx` device px wide is centred, nearest world coordinate `c`, so
 * both its edges land on whole device pixels at quantum `q`: on a whole pixel for an even width
 * and on a half pixel for an odd one. The glyph legs place their centrelines by the same rule
 * (`glyphGeometry.legCentre`). A degenerate quantum reads as 1, as in `quantumOf`.
 */
export function strokeCentre(c: number, widthPx: number, q: number): number {
  const qq = quantumOf(q);
  return (Math.round(c * qq - widthPx / 2) + widthPx / 2) / qq;
}

/**
 * The quantum every rule uses. A quantum of 0, a negative number, NaN or Infinity reads as
 * 1: a live closure can hand a degenerate value during camera setup, and dividing by it would
 * throw geometry to Infinity inside the Pixi ticker and blank the board.
 */
export function quantumOf(q: number): number {
  return q > 0 && Number.isFinite(q) ? q : 1;
}

/**
 * The body and outline rule: a world width `w` in whole device px at quantum `q`, at least 1.
 * Scales with the board and never drops under one device pixel.
 */
export function W(w: number, q: number): number {
  return Math.max(1, Math.round(w * quantumOf(q)));
}

/**
 * The thinnest a curved stroke draws, in device px. A ring one device pixel wide, rasterised with
 * antialiasing off, drops pixels where its band falls between pixel centres and reads as broken;
 * a ring 1.5 device px wide holds a pixel centre on every ray. Straight strokes keep the one-pixel
 * floor, since their edges sit on whole device pixels.
 */
export const CURVED_STROKE_MIN_PX = 1.5;

/**
 * The curved-stroke rule: a ring or arc of world width `w` in device px at quantum `q`, the
 * outline rule's whole device px but never under {@link CURVED_STROKE_MIN_PX}.
 */
export function curvedW(w: number, q: number): number {
  return Math.max(CURVED_STROKE_MIN_PX, W(w, q));
}

/**
 * The chassis outline's stroke in `u`. The shipped design keeps the locked 3u structural
 * weight with its outer edge on the shared `INSET`, which puts the band 2..5 world px inside
 * the cell edge at zoom 1.
 */
export const CHASSIS_STROKE_U = LOCKED_SKIN.strokeStructural;

/**
 * Where the drawn chassis outline sits, in device px measured inward from the cell edge, at
 * quantum `q`: the outer edge at `round(INSET * q)` and the inner edge one outline width in.
 * The drawer and the capture measurer both read this, so the measurer samples the band the
 * renderer drew. `strokeU` is the outline's weight in `u`; the drawers pass their skin's
 * structural weight, which for the one shipped skin is `CHASSIS_STROKE_U`.
 */
export function chassisBand(q: number, strokeU: number = CHASSIS_STROKE_U): { outer: number; inner: number } {
  const qq = quantumOf(q);
  const outer = Math.round(INSET * qq);
  return { outer, inner: outer + W(strokeU * U_TO_PX, qq) };
}

/** A band's two edges in device px, measured inward from the cell edge; outward is negative. */
export interface Band {
  outer: number;
  inner: number;
}

/**
 * Where the hover ring sits at quantum `q`: its inner edge on the chassis band's outer edge, so it
 * touches the chassis from outside with no board-coloured row between and no overlap, and one
 * `W(1, q)` wide. 1 to 2 at quantum 1.
 */
export function hoverBand(q: number): Band {
  const qq = quantumOf(q);
  const inner = chassisBand(qq).outer;
  return { outer: inner - W(SIZE_TABLE.hoverRing.native, qq), inner };
}

/**
 * Where the selection outline and its corner ticks sit at quantum `q`: the outer edge at
 * `round(q)`, one `W(2, q)` wide. 1 to 3 at quantum 1, the band the shipped 2 px stroke centred
 * on `INSET` covered.
 */
export function selectionBand(q: number): Band {
  const qq = quantumOf(q);
  const outer = Math.round((INSET - 1) * qq);
  return { outer, inner: outer + W(SIZE_TABLE.selection.native, qq) };
}

/**
 * How far outside the box edge a faulted machine's alert ring is centred, in `u`. The machine
 * state module re-exports it with the reasons the number was chosen.
 */
export const ALERT_RING_OUTSET_U = 3;

/**
 * Where a faulted machine's alert ring sits at quantum `q`: centred on `round(3u x q)` outside
 * the box edge, `W(strokeU, q)` wide, the wider half outward. -4 to -2 at quantum 1. `strokeU` is
 * the ring's weight in `u`, the skin's detail weight; the locked skin's is the default.
 */
export function alertRingBand(q: number, strokeU: number = LOCKED_SKIN.strokeDetail): Band {
  const qq = quantumOf(q);
  const t = W(strokeU * U_TO_PX, qq);
  const centre = Math.round(ALERT_RING_OUTSET_U * U_TO_PX * qq);
  const inward = Math.floor(t / 2);
  return { outer: -(centre + t - inward), inner: -(centre - inward) };
}

/** One axis-aligned rectangle in world px. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The four sides of an outline. */
export interface OutlineRects {
  top: Rect;
  right: Rect;
  bottom: Rect;
  left: Rect;
}

/**
 * An axis-aligned outline as four filled rects whose edges are whole device px, with one
 * width for all four sides.
 *
 * `boxW x boxH` is the box in world px, `outerInset` how far in from the box edge the outer
 * edge sits and `strokeW` the outline's world width. Rects are in world px relative to the
 * box origin, which the caller keeps on a whole device px (the machine root is snapped and
 * the camera translate is snapped), so every edge here lands on a whole device px too.
 *
 * The width is computed once and used for all four sides, so a side can't come out a pixel
 * wider than the one opposite it, which a centred stroke on a fractional edge does. Filled
 * rects also skip stroke-join tessellation, the same choice the belt rails make.
 */
export function deviceOutline(
  boxW: number,
  boxH: number,
  outerInset: number,
  strokeW: number,
  q: number,
): OutlineRects {
  const qq = quantumOf(q);
  const t = W(strokeW, qq);
  const o = Math.round(outerInset * qq);
  const x1 = Math.round(boxW * qq) - o;
  const y1 = Math.round(boxH * qq) - o;
  const d = (n: number): number => n / qq;
  return {
    top: { x: d(o), y: d(o), w: d(x1 - o), h: d(t) },
    right: { x: d(x1 - t), y: d(o), w: d(t), h: d(y1 - o) },
    bottom: { x: d(o), y: d(y1 - t), w: d(x1 - o), h: d(t) },
    left: { x: d(o), y: d(o), w: d(t), h: d(y1 - o) },
  };
}

// ---------------------------------------------------------------------------
// Native sizes that used to live in Pixi layer modules
// ---------------------------------------------------------------------------

/**
 * The item dot's opaque core radius, world px: a 4.8 px ringless dot. Moved here from the item
 * layer, which re-exports it, so the size table can read it without importing Pixi.
 */
export const CORE_R = 2.4;

/** The comet head's radius, world px, forward and reply. Moved here from the wire layer. */
export const HEAD_R = 3;

/**
 * The thinnest a cable is drawn, in CSS px. Moved here from the wire layer, which re-exports it;
 * the cable's guide entry keeps it as its minimum.
 */
export const MIN_CABLE_SCREEN_PX = 1;

/**
 * A belt plug cap's radius in world px at zoom 1: the role-coloured disc where a belt end plugs
 * into a machine port, sized so the role reads as the end's dominant element. Moved here from the
 * belt layer so the capture measurer imports it instead of reading the layer's source.
 */
export const CAP_R = 6;

/** The camera's minimum zoom. Moved here from the belt layer, which clamped its cap growth to it. */
export const MIN_SCALE = 0.25;

/**
 * The belt layer's tread detail cut, in device px per cell (`scale x CELL`): at or above it a
 * straight tile draws the marching 10-on, 6-off dash, and below it one static tick on the tile
 * centre, because the fine dash smears into a blur. One inclusive threshold, no hysteresis. It is
 * 24 rather than the machine cut's 16 so the full-width corner tread doesn't smear between zoom
 * 0.5 and 1 (below the cut a corner draws the bend cue tick). The wire layer keeps its own 16.
 */
export const LOD_MIN_TREAD_PX = 24;

/**
 * The machine detail cut, in device px per cell (`scale x CELL`): below it a machine draws as a
 * solid block with no outline, glyph or port nubs, since a 2u detail stroke would fall under one
 * device pixel. The machine layer re-exports it for its existing importers.
 */
export const LOD_MIN_MACHINE_PX = 16;

// ---------------------------------------------------------------------------
// The three role rules
// ---------------------------------------------------------------------------

/**
 * The chassis outline's width in device px at quantum `q`. Guides are capped at it, so a rail or
 * a cable never outweighs the outlines it connects.
 */
export function chassisOutlineW(q: number): number {
  return W(SIZE_TABLE.chassisOutline.native, q);
}

/**
 * The guide rule: a world width `w` in whole device px at quantum `q`, at least 1 and at most the
 * chassis outline's width at the same quantum.
 */
export function guide(w: number, q: number): number {
  return Math.min(W(w, q), chassisOutlineW(q));
}

/**
 * A cable's width in device px: `CABLE_WIDTH` scaled with the board, never under
 * `MIN_CABLE_SCREEN_PX` CSS px at pixel ratio `dpr`, and at most the chassis outline's width.
 */
export function cableWidth(q: number, dpr: number): number {
  const qq = quantumOf(q);
  const floor = Math.max(1, Math.round(MIN_CABLE_SCREEN_PX * (dpr > 0 && Number.isFinite(dpr) ? dpr : 1)));
  return Math.min(Math.max(Math.round(CABLE_WIDTH * qq), floor), chassisOutlineW(qq));
}

/**
 * The widest a marker may be drawn, world px across: 0.35 of a cell (11.2 at the shipped
 * `CELL = 32`). Measured across, so a marker can't read as wider than the cell it sits in.
 */
export const MARKER_MAX_ACROSS = 0.35 * CELL;

/**
 * The marker rule: a marker's diameter in world px at camera zoom `zoom`. Its native size at
 * zoom 1 and above; below zoom 1 it grows to keep its size on screen, and stops at
 * `MARKER_MAX_ACROSS`. A marker already wider than the cap at zoom 1 never grows. Unrounded: a
 * marker is a filled shape, not a stroke. A zoom that is not a finite number above 0 reads as 1.
 */
export function markerAcross(native: number, zoom: number): number {
  const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  return Math.max(native, Math.min(native / Math.min(1, z), MARKER_MAX_ACROSS));
}

/**
 * The belt lane in device px: twice `round(laneHalf * q)`, so the lane is symmetric about the
 * tile centre by construction. The same `d` the rail band uses.
 */
export function laneWidth(q: number): number {
  return 2 * Math.round(BELT_GEOM.laneHalf * quantumOf(q));
}

// ---------------------------------------------------------------------------
// The entries
// ---------------------------------------------------------------------------

/** Which rule an entry follows. */
export type SizeRole = 'outline' | 'body' | 'guide' | 'marker';

/** One size table entry. */
export interface SizeEntry {
  role: SizeRole;
  /** The native size in world px at zoom 1: a stroke's width, or a marker's or a body's width across. */
  native: number;
  /**
   * The drawn size in device px at camera zoom `zoom` and pixel ratio `dpr`. Whole for strokes,
   * bodies and guides; a marker's diameter is a filled shape's and is not rounded.
   */
  device(zoom: number, dpr: number): number;
}

function outline(native: number): SizeEntry {
  return { role: 'outline', native, device: (zoom, dpr) => W(native, zoom * dpr) };
}

function marker(native: number): SizeEntry {
  return { role: 'marker', native, device: (zoom, dpr) => markerAcross(native, zoom) * quantumOf(zoom * dpr) };
}

/**
 * Every drawn size the board uses, one named entry each.
 *
 * The drawers read their entry here: the hover ring, the selection outline, the nub strokes, the
 * collar ring, the tread band and the plug stem. The chassis outline, glyph strokes, the label border
 * and the alert ring are drawn at the skin's own stroke weights, so a test skin can draw them at
 * another width; their entries are the locked skin's, and `sizeTable.test.ts` holds each to the
 * width its drawer gives for the locked skin. The lane is drawn from `railBandAt`'s `d`, held to its
 * entry the same way.
 */
export const SIZE_TABLE = {
  /** The machine chassis outline: the skin's 3u structural stroke. */
  chassisOutline: outline(CHASSIS_STROKE_U * U_TO_PX),
  /** Glyph strokes: the skin's 2u detail stroke. */
  glyphStroke: outline(LOCKED_SKIN.strokeDetail * U_TO_PX),
  /** A label box's border: a label box is an outline, at the detail weight. */
  labelBorder: outline(LOCKED_SKIN.strokeDetail * U_TO_PX),
  /** A faulted machine's alert ring, at the detail weight. */
  alertRing: outline(LOCKED_SKIN.strokeDetail * U_TO_PX),
  /** The selection outline and its corner ticks. */
  selection: outline(2),
  /** The hover ring. */
  hoverRing: outline(1),
  /** The rotate handle's ring. */
  rotateRing: outline(1.5),
  /** The rotate handle's hover halo. */
  rotateHalo: outline(1),
  /** The rotate handle's arrow arc. */
  rotateArc: outline(1.25),
  /** A belt-end grab handle's rim. */
  grabRim: outline(1.5),
  /** The overlay ring on a stranded dock. */
  strandedDockRing: outline(2),
  /** Port nub strokes: the Out stem and the fault-port ring. */
  nubStroke: outline(NUB_STROKE),
  /** The junction collar's ring stroke. */
  collarRing: outline(NUB_RING_STROKE),
  /** The belt tread: the dash and the low-zoom tick. */
  treadBand: outline(BELT_GEOM.band),
  /** A belt's plug stem into a port. */
  plugStem: outline(8),
  /** The belt lane between the rails. */
  lane: { role: 'body', native: 2 * BELT_GEOM.laneHalf, device: (zoom, dpr) => laneWidth(zoom * dpr) } as SizeEntry,
  /** The belt rails. */
  rail: { role: 'guide', native: BELT_GEOM.rail, device: (zoom, dpr) => guide(BELT_GEOM.rail, zoom * dpr) } as SizeEntry,
  /** Cables, with their one-CSS-px minimum. */
  cable: { role: 'guide', native: CABLE_WIDTH, device: (zoom, dpr) => cableWidth(zoom * dpr, dpr) } as SizeEntry,
  /** A belt end cap, 12 across: wider than the marker cap, so it scales with the board. */
  beltCap: marker(2 * CAP_R),
  /**
   * A fault-exit plug cap: a ring on the cap's radius stroked a third of it, so 14 across at zoom 1.
   * Wider than the marker cap, so it scales with the board.
   */
  faultCap: marker(2 * (CAP_R + CAP_R / 6)),
  /** A junction collar: ring radius plus half its stroke, doubled. Wider than the cap, so it scales with the board. */
  collar: marker(2 * (NUB_RING_R + NUB_RING_STROKE / 2)),
  /** An item dot. */
  itemDot: marker(2 * CORE_R),
  /** A comet head. */
  cometHead: marker(2 * HEAD_R),
} satisfies Record<string, SizeEntry>;

// ---------------------------------------------------------------------------
// The belt end marks
// ---------------------------------------------------------------------------
//
// The belt layer draws these and the capture measurer masks and grades them, and both call the
// functions below, so the measurer reads the sizes the renderer drew. Caps and collars are
// markers wider than `MARKER_MAX_ACROSS` at zoom 1, so they never grow: they scale with the board
// at every zoom. Their ring strokes are curved strokes and the plug stem a straight one, each
// floored on its rule.

/** A belt plug cap's radius in world px at camera zoom `zoom`: `CAP_R` at every zoom. */
export function beltCapRadius(zoom: number): number {
  return markerAcross(SIZE_TABLE.beltCap.native, zoom) / 2;
}

/**
 * A fault-exit plug cap's ring stroke in world px at quantum `q`: a third of `CAP_R` on the
 * curved-stroke rule, never under 1.5 device px. Its core disc has a third of `CAP_R` as radius.
 */
export function faultCapRingStroke(q: number): number {
  const qq = quantumOf(q);
  return curvedW(CAP_R / 3, qq) / qq;
}

/**
 * A fault-exit plug cap's ring radius (the stroke's centre line) in world px at camera zoom `zoom`
 * and quantum `q`. The ring's outer edge stays where it is at zoom 1, half the cap's 14 px marker
 * diameter, so the cap doesn't grow; where the stroke takes its device-pixel floor it widens
 * inward. `CAP_R` at zoom 1.
 */
export function faultCapRingRadius(zoom: number, q: number): number {
  return markerAcross(SIZE_TABLE.faultCap.native, zoom) / 2 - faultCapRingStroke(q) / 2;
}

/**
 * The junction collar's ring radius (the stroke's centre line) in world px at camera zoom `zoom`:
 * half the collar's marker diameter less half its native stroke, which is `NUB_RING_R` at every zoom.
 */
export function collarRingRadius(zoom: number): number {
  return markerAcross(SIZE_TABLE.collar.native, zoom) / 2 - NUB_RING_STROKE / 2;
}

/** The junction collar's ring stroke in world px at quantum `q`: `NUB_RING_STROKE` on the curved-stroke rule. */
export function collarRingStroke(q: number): number {
  const qq = quantumOf(q);
  return curvedW(SIZE_TABLE.collarRing.native, qq) / qq;
}

/** The plug stem's width in world px at quantum `q`: its 8 px native on the outline rule, whole device px and at least 1. */
export function plugStemWidth(q: number): number {
  const qq = quantumOf(q);
  return W(SIZE_TABLE.plugStem.native, qq) / qq;
}
