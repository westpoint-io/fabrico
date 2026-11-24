import { describe, expect, it } from 'vitest';
import { cameraSnapOffset } from './cameraSnap.ts';

// cameraSnap.test.ts - the render-only camera translate snap, driven with plain numbers.
//
// `bootPixi` can't run under vitest's node environment (no window, no WebGL), so the snap is
// a pure function of the camera pan, the zoom and the renderer resolution, and this file
// drives it directly. The wiring into `bootPixi` is measured in the browser by the capture
// set, whose outline grader fails any machine side with a grey fringe.

/** The boot camera the real app reads at ratio 1 on the demo board. */
const BOOT = { x: 252.84852216748777, y: 360.4076354679803, zoom: 1.3027 };

function whole(v: number): boolean {
  return Math.abs(v - Math.round(v)) < 1e-9;
}

describe('cameraSnapOffset', () => {
  it('moves the boot pan onto whole device px at ratio 1', () => {
    const o = cameraSnapOffset(BOOT.x, BOOT.y, BOOT.zoom, 1);
    expect(whole((BOOT.x + o.x * BOOT.zoom) * 1)).toBe(true);
    expect(whole((BOOT.y + o.y * BOOT.zoom) * 1)).toBe(true);
  });

  it('moves the boot pan onto whole device px at ratio 1.181793212890625', () => {
    const r = 1.181793212890625;
    const o = cameraSnapOffset(BOOT.x, BOOT.y, BOOT.zoom, r);
    expect(whole((BOOT.x + o.x * BOOT.zoom) * r)).toBe(true);
    expect(whole((BOOT.y + o.y * BOOT.zoom) * r)).toBe(true);
  });

  it('never moves the drawn pan by more than half a device px', () => {
    const o = cameraSnapOffset(BOOT.x, BOOT.y, BOOT.zoom, 1);
    expect(Math.abs(o.x * BOOT.zoom)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(o.y * BOOT.zoom)).toBeLessThanOrEqual(0.5);
  });

  it('returns 0 on both axes for a pan that is already whole', () => {
    expect(cameraSnapOffset(253, -360, 1.3027, 1)).toEqual({ x: 0, y: 0 });
    expect(cameraSnapOffset(126.5, 40, 2, 2)).toEqual({ x: 0, y: 0 });
  });

  it('returns 0 on both axes for a zoom or resolution of 0, NaN or Infinity', () => {
    for (const bad of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(cameraSnapOffset(BOOT.x, BOOT.y, bad, 1)).toEqual({ x: 0, y: 0 });
      expect(cameraSnapOffset(BOOT.x, BOOT.y, BOOT.zoom, bad)).toEqual({ x: 0, y: 0 });
    }
  });

  it('returns 0 on both axes for a pan of NaN', () => {
    expect(cameraSnapOffset(Number.NaN, Number.NaN, 1, 1)).toEqual({ x: 0, y: 0 });
  });
});
