// The camera translate snap: moves what is drawn so the camera pan lands on whole device
// pixels, without touching the camera.
//
// The camera writes its pan unrounded, so a world point that sits on a whole device pixel
// relative to the world origin still lands between two screen pixels. With antialiasing on,
// every edge on the board then half-covers a pixel and shows a grey fringe, however carefully
// each layer places its own edges. Snapping the pan in the camera itself would make pointer
// math inexact and feed rounded values back through every gesture.
//
// So the renderer puts one container between the camera and the layers, and each frame sets
// its position to this offset: the difference between the pan rounded to a whole device pixel
// and the exact pan, in world units. The camera keeps the exact pan; only the drawing moves,
// by at most half a device pixel. The value flows one way, from camera to drawing, and is never
// written into the camera, a GridCommand, the scene or the scene tick.
//
// This module imports nothing from pixi.js, so `cameraSnap.test.ts` drives it with plain
// numbers.

/**
 * The world-unit offset that puts a camera pan of `(tx, ty)` CSS px on whole device px, at
 * camera zoom `zoom` and renderer resolution `resolution`.
 *
 * Under the camera, a world point `x` lands at device px `((x + offset) * zoom + tx) * r`,
 * so an offset of `(round(tx * r) - tx * r) / (r * zoom)` makes the pan part a whole number.
 * A zoom, resolution or pan that is not a finite number (or a zoom or resolution not above 0)
 * returns no offset, so a camera-init transient can't put NaN into the scene graph.
 */
export function cameraSnapOffset(
  tx: number,
  ty: number,
  zoom: number,
  resolution: number,
): { x: number; y: number } {
  const ok =
    Number.isFinite(tx) &&
    Number.isFinite(ty) &&
    Number.isFinite(zoom) &&
    Number.isFinite(resolution) &&
    zoom > 0 &&
    resolution > 0;
  if (!ok) return { x: 0, y: 0 };
  const k = resolution * zoom;
  return {
    x: (Math.round(tx * resolution) - tx * resolution) / k,
    y: (Math.round(ty * resolution) - ty * resolution) / k,
  };
}
