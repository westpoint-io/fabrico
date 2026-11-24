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

import { CELL, INSET } from '../../shared/geometry';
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
