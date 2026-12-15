// The factory-floor grid layer (UI-SPEC "Grid & camera"): the buildable floor
// fill plus minor (every cell) and major (every 8 cells) guide lines.
//
// The layer is a child of the camera Container, so it draws in WORLD space. It
// re-tiles to cover exactly the currently-visible world rectangle on every
// camera pan/zoom (and on resize) — a quiet, infinite-feeling floor that costs
// nothing while idle (`isRenderGroup` promotes it to its own GPU group).

import { Container, Graphics } from 'pixi.js';
import { CELL, MAJOR_EVERY } from '../../../shared/geometry';
import { LOCKED_SKIN } from '../synth/skins/locked';
import type { Skin } from '../synth/skin';
import type { Camera } from '../camera';
import { quantumOf, strokeCentre } from '../sizeTable';

// NAV-06 level-of-detail hard cut: minor guide lines are drawn only while an
// on-screen cell is at least this many pixels wide (scale * CELL). Below it the
// minor mesh would shrink into a muddy sub-pixel shimmer, so it is omitted
// entirely (a hard cut, not a fade) and only the major orientation lines remain.
// CELL=32 -> minors drawn iff scale >= 0.3125.
const MINOR_LOD_MIN_CELL_PX = 10;

/** The guide lines' screen widths in CSS px, before rounding to whole device pixels. */
const MINOR_CSS_PX = 1;
const MAJOR_CSS_PX = 1.5;

/**
 * A guide line's width in whole device px at pixel ratio `dpr`: `cssPx` CSS px rounded, at
 * least 1. The board is antialiased, so a line whose edges fall between device pixels shows
 * as two dimmer columns instead of one line in its own colour. A whole-pixel width centred
 * by `strokeCentre` puts both edges on pixel boundaries, which is the line the board drew
 * before antialiasing (a 1.5 CSS px major line covered two pixel centres at ratio 1).
 */
export function guideLinePx(cssPx: number, dpr: number): number {
  return Math.max(1, Math.round(cssPx * quantumOf(dpr)));
}

export interface GridLayer {
  layer: Container;
  /**
   * Re-tile the floor + lines to cover the visible viewport. `dpr` is the renderer's
   * resolution, so each line lands on whole device pixels.
   */
  redraw(cam: Camera, screenW: number, screenH: number, dpr?: number): void;
}

export function createGridLayer(): GridLayer {
  const layer = new Container({ isRenderGroup: true });
  const floor = new Graphics();
  const lines = new Graphics();
  layer.addChild(floor, lines);

  // The floor substrate is NOT an accent (style-bible section 1): it reads off the
  // neutral ramp so it belongs to the same world as the sprites. Darkest ramp step
  // (index 0) is the buildable floor; the next step is the quiet minor guide; a
  // touch brighter (index 2) is the major orientation line. All three derive from
  // the ONE locked skin (D-22), so they are fixed for the app lifetime.
  const skin: Skin = LOCKED_SKIN;
  const floorColor = skin.palette.ramp[0];
  const minorColor = skin.palette.ramp[1];
  const majorColor = skin.palette.ramp[2];

  const redraw = (cam: Camera, screenW: number, screenH: number, dpr = 1): void => {
    // Visible world rectangle (one cell of bleed so a partial pan shows no seam).
    const tl = cam.screenToWorld(0, 0);
    const br = cam.screenToWorld(screenW, screenH);
    const cx0 = Math.floor(tl.x / CELL) - 1;
    const cy0 = Math.floor(tl.y / CELL) - 1;
    const cx1 = Math.ceil(br.x / CELL) + 1;
    const cy1 = Math.ceil(br.y / CELL) + 1;
    const wx0 = cx0 * CELL;
    const wy0 = cy0 * CELL;
    const wx1 = cx1 * CELL;
    const wy1 = cy1 * CELL;

    // Guide lines keep one screen width at any zoom, a whole number of device pixels,
    // centred so both edges land on pixel boundaries. The camera translate is already
    // snapped to whole device pixels, so world 0 sits on a pixel boundary.
    const scale = cam.container.scale.x || 1;
    const q = scale * quantumOf(dpr);
    const minorPx = guideLinePx(MINOR_CSS_PX, dpr);
    const majorPx = guideLinePx(MAJOR_CSS_PX, dpr);
    const minorW = minorPx / q;
    const majorW = majorPx / q;

    floor
      .clear()
      .rect(wx0, wy0, wx1 - wx0, wy1 - wy0)
      .fill({ color: floorColor });

    lines.clear();

    // Minor cell guides — present but never shouting (skip the major columns/rows).
    // NAV-06 LOD: only plotted while a cell is legible (>= 10px on screen); below
    // that the whole minor pass (loops + stroke) is omitted so the floor stays
    // clean when zoomed out. Majors below are always drawn for orientation.
    if (scale * CELL >= MINOR_LOD_MIN_CELL_PX) {
      for (let c = cx0; c <= cx1; c++) {
        if (c % MAJOR_EVERY === 0) continue;
        const x = strokeCentre(c * CELL, minorPx, q);
        lines.moveTo(x, wy0).lineTo(x, wy1);
      }
      for (let r = cy0; r <= cy1; r++) {
        if (r % MAJOR_EVERY === 0) continue;
        const y = strokeCentre(r * CELL, minorPx, q);
        lines.moveTo(wx0, y).lineTo(wx1, y);
      }
      lines.stroke({ width: minorW, color: minorColor });
    }

    // Major orientation lines, every MAJOR_EVERY cells — slightly brighter.
    for (let c = cx0; c <= cx1; c++) {
      if (c % MAJOR_EVERY !== 0) continue;
      const x = strokeCentre(c * CELL, majorPx, q);
      lines.moveTo(x, wy0).lineTo(x, wy1);
    }
    for (let r = cy0; r <= cy1; r++) {
      if (r % MAJOR_EVERY !== 0) continue;
      const y = strokeCentre(r * CELL, majorPx, q);
      lines.moveTo(wx0, y).lineTo(wx1, y);
    }
    lines.stroke({ width: majorW, color: majorColor });
  };

  return { layer, redraw };
}
