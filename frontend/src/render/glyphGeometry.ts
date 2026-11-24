// Glyph geometry on whole device pixels: the authored SVG paths in, plain draw commands out.
//
// THIS FILE IMPORTS NOTHING FROM PIXI AND NOTHING FROM THE DOM, so its tests run with no GL and
// the capture measurer can read the same numbers. `svgAssets.ts` plots the commands into a
// `GraphicsContext`.
//
// WHY THE GLYPH ISN'T PARSED BY PIXI ANY MORE. Pixi's SVG parser tessellates the authored strokes
// once, at their author width, and the glyph Graphics scales that geometry by the camera. A 2u leg
// then covers 2.6 device px at boot zoom, and where its two edges fall depends on where the leg
// sits, so one leg reads 3 px and its neighbour 2. Here each stroked leg is rebuilt per device
// quantum as a filled rect whose two edges sit on whole device pixels, at the size table's width
// for a 2u stroke (never under one device pixel), so every leg of a glyph reads the same width at
// every zoom.
//
// THE UNITS. Commands are in the art's author units, the glyph Graphics' own frame. `fitScale` is
// world px per author unit (the glyph Graphics' scale) and `q` device px per world px, so one
// author unit is `k = q * fitScale` device px. "On a whole device pixel" means `v * k` is a whole
// number relative to the glyph's origin; the machine layer puts that origin on a whole device pixel.

import { quantumOf, W } from './sizeTable';

/** One authored `<path>`, as the shape gate needs to see it. */
export interface GlyphPart {
  /** The `data-part` attribute. Every authored path carries one. */
  part: string;
  /** The `d` attribute, verbatim. */
  d: string;
  /**
   * Whether this part is STROKED, read off the authored attributes:
   * `fill="none" stroke="..."` is stroked, a fill part is not. See
   * `shapeDistinctness.test.ts`'s `EDGE_ORIENTATION` for why the distinction is
   * load-bearing rather than cosmetic.
   */
  stroked: boolean;
}

/**
 * Every `<path .../>` tag in the authored markup, in document order, with the header comment cut
 * off first: everything before the root `<svg` tag is ignored.
 */
function pathTags(svgText: string): string[] {
  return svgText.slice(svgText.indexOf('<svg')).match(/<path\b[^>]*\/>/g) ?? [];
}

/** The `data-part` and `d` of one path tag, throwing when either is missing. */
function partAndD(tag: string): { part: string; d: string } {
  const part = /data-part="([^"]*)"/.exec(tag)?.[1];
  const d = /\bd="([^"]*)"/.exec(tag)?.[1];
  if (part === undefined || d === undefined) {
    throw new Error(`glyphOccupancy: a <path> is missing data-part or d: ${tag}`);
  }
  return { part, d };
}

/**
 * Every authored `<path>` in the file, in document order.
 *
 * THE HEADER COMMENT IS STRIPPED FIRST. Every shipped asset opens with a long provenance docblock
 * that NAMES other parts and quotes other `d` strings; a scanner that read the whole text would
 * find paths that are not drawn.
 *
 * Throws on a path with no `data-part` or no `d`: both are authored on every path in this repo,
 * and a silently-skipped part is a silently-shrunk measurement.
 */
export function parseParts(svgText: string): GlyphPart[] {
  const out: GlyphPart[] = [];
  for (const tag of pathTags(svgText)) {
    const { part, d } = partAndD(tag);
    const stroke = /\bstroke="([^"]*)"/.exec(tag)?.[1];
    out.push({ part, d, stroked: stroke !== undefined && stroke !== 'none' });
  }
  if (out.length === 0) throw new Error('glyphOccupancy: the file declares no <path> at all');
  return out;
}

/** One run of a path between two `M` commands, as absolute points. */
export interface GlyphSubpath {
  points: [number, number][];
  /** True when the run ends in `Z`: the last point joins the first. */
  closed: boolean;
}

/** One authored path with its paint, ready to be drawn. */
export interface GlyphPath {
  part: string;
  subpaths: GlyphSubpath[];
  /** The fill colour, or null for `fill="none"`. */
  fill: string | null;
  /** The stroke colour, or null when the path isn't stroked. */
  stroke: string | null;
  /** `stroke-width` in author units (SVG's default 1 when the attribute is absent). */
  strokeWidth: number;
}

/**
 * Every authored path's points and paint. Paths use absolute M, H, V, L and Z only (the authoring
 * contract in `render/assets/README.md`); any other command throws, naming the path, so a curve or
 * a relative command can't be drawn as if it were a straight absolute run. A path with no `fill`
 * attribute throws too: SVG would paint it black, which no shipped glyph means.
 */
export function parseGlyphPaths(svgText: string): GlyphPath[] {
  const tags = pathTags(svgText);
  if (tags.length === 0) throw new Error('glyphGeometry: the file declares no <path> at all');
  const out: GlyphPath[] = [];
  for (const tag of tags) {
    const { part, d } = partAndD(tag);
    const attr = (name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];
    const fillAttr = attr('fill');
    if (fillAttr === undefined) throw new Error(`glyphGeometry: ${part}: the path declares no fill`);
    const strokeAttr = attr('stroke');
    out.push({
      part,
      subpaths: parseD(part, d),
      fill: fillAttr === 'none' ? null : fillAttr,
      stroke: strokeAttr === undefined || strokeAttr === 'none' ? null : strokeAttr,
      strokeWidth: Number(attr('stroke-width') ?? '1'),
    });
  }
  return out;
}

/** The `d` attribute as subpaths of absolute points. */
function parseD(part: string, d: string): GlyphSubpath[] {
  const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
  const isCmd = (t: string | undefined) => t !== undefined && /^[A-Za-z]$/.test(t);
  const subpaths: GlyphSubpath[] = [];
  let current: GlyphSubpath | null = null;
  let i = 0;
  let cmd = '';
  let x = 0;
  let y = 0;
  const num = (): number => {
    const t = tokens[i++];
    if (t === undefined || isCmd(t)) throw new Error(`glyphGeometry: ${part}: command ${cmd} is missing a number`);
    return Number(t);
  };
  const lineTo = (nx: number, ny: number) => {
    if (current === null) throw new Error(`glyphGeometry: ${part}: a line before any M`);
    x = nx;
    y = ny;
    current.points.push([x, y]);
  };
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++] as string;
    else if (cmd === '' || cmd === 'Z') throw new Error(`glyphGeometry: ${part}: a number with no command`);
    switch (cmd) {
      case 'M':
        x = num();
        y = num();
        current = { points: [[x, y]], closed: false };
        subpaths.push(current);
        // Further pairs after an M are implicit L commands, as SVG reads them.
        cmd = 'L';
        break;
      case 'H':
        lineTo(num(), y);
        break;
      case 'V':
        lineTo(x, num());
        break;
      case 'L': {
        const nx = num();
        lineTo(nx, num());
        break;
      }
      case 'Z': {
        if (current === null) throw new Error(`glyphGeometry: ${part}: Z before any M`);
        current.closed = true;
        // A Z that returns to a point the path already wrote leaves that duplicate out.
        const [fx, fy] = current.points[0];
        const last = current.points[current.points.length - 1];
        if (current.points.length > 1 && last[0] === fx && last[1] === fy) current.points.pop();
        x = fx;
        y = fy;
        current = null;
        break;
      }
      default:
        throw new Error(`glyphGeometry: ${part}: command ${cmd} isn't an absolute M, H, V, L or Z`);
    }
  }
  return subpaths;
}

/** A filled axis-aligned rect: one stroked H or V leg. */
export interface GlyphRect {
  kind: 'rect';
  part: string;
  /** The leg's direction: an H leg's width across is `h`, a V leg's is `w`. */
  orient: 'H' | 'V';
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

/** A filled polygon: a fill part, its corners snapped. `points` is flat x, y pairs. */
export interface GlyphPolygon {
  kind: 'polygon';
  part: string;
  points: number[];
  color: string;
}

/** A stroked polyline: a run with a diagonal in it, miter joins and butt ends. */
export interface GlyphPolyline {
  kind: 'polyline';
  part: string;
  points: number[];
  closed: boolean;
  /** Stroke width in author units. */
  width: number;
  color: string;
}

export type GlyphCommand = GlyphRect | GlyphPolygon | GlyphPolyline;

/**
 * Where a stroked leg authored on centreline `c` is drawn, in author units, and how wide, in device
 * px: the centreline moved so both edges land on whole device pixels at `k = q * fitScale`. The one
 * formula `glyphCommands` draws with and the capture measurer reads with.
 */
export function legCentre(c: number, strokeWidth: number, fitScale: number, q: number): { centre: number; widthPx: number; k: number } {
  const qq = quantumOf(q);
  const fit = fitScale > 0 && Number.isFinite(fitScale) ? fitScale : 1;
  const k = qq * fit;
  const widthPx = W(strokeWidth * fit, qq);
  return { centre: (Math.round(c * k - widthPx / 2) + widthPx / 2) / k, widthPx, k };
}

/**
 * The draw commands for `paths` at fit scale `fitScale` and device quantum `q`.
 *
 * With `k = q * fitScale` device px per author unit, each stroked path is `Wd = W(strokeWidth *
 * fitScale, q)` device px wide: the size table's outline rule, so never under one device pixel.
 *
 * - A run made only of H and V legs draws each leg as a filled rect. The leg's centreline moves to
 *   `(round(c * k - Wd / 2) + Wd / 2) / k`, which puts both edges on whole device pixels. Where
 *   two legs join, each rect runs on past the join by half the width, so the two cover the corner
 *   square the way a miter join does. An open end stops at the authored end rounded to a whole
 *   device pixel, a butt cap.
 * - A run with a diagonal in it draws as one stroked polyline at `Wd / k` author units, miter
 *   joins and butt ends, its corners moved onto the same centreline lattice so it meets any leg it
 *   shares a point with. A diagonal edge can't sit on a pixel boundary, so only its width is snapped.
 * - A fill snaps each corner to a whole device pixel.
 *
 * At a whole quantum where the authored width is already whole (quantum 1, fit 1, the 2u stroke)
 * every coordinate keeps its authored value. A quantum of 0, NaN or Infinity reads as 1.
 */
export function glyphCommands(paths: readonly GlyphPath[], fitScale: number, q: number): GlyphCommand[] {
  const qq = quantumOf(q);
  const fit = fitScale > 0 && Number.isFinite(fitScale) ? fitScale : 1;
  const k = qq * fit;
  const lattice = (v: number) => Math.round(v * k) / k;
  const out: GlyphCommand[] = [];
  for (const path of paths) {
    if (path.fill !== null) {
      for (const sp of path.subpaths) {
        if (sp.points.length < 3) continue;
        out.push({ kind: 'polygon', part: path.part, points: sp.points.flatMap(([x, y]) => [lattice(x), lattice(y)]), color: path.fill });
      }
    }
    if (path.stroke === null) continue;
    const wd = W(path.strokeWidth * fit, qq);
    const half = wd / (2 * k);
    const centre = (v: number) => legCentre(v, path.strokeWidth, fit, qq).centre;
    for (const sp of path.subpaths) {
      const pts = sp.points;
      const n = pts.length;
      if (n < 2) continue;
      const segCount = sp.closed ? n : n - 1;
      const segs: [number, number][] = [];
      for (let s = 0; s < segCount; s++) segs.push([s, (s + 1) % n]);
      const diagonal = segs.some(([a, b]) => pts[a][0] !== pts[b][0] && pts[a][1] !== pts[b][1]);
      if (diagonal) {
        out.push({
          kind: 'polyline',
          part: path.part,
          points: pts.flatMap(([x, y]) => [centre(x), centre(y)]),
          closed: sp.closed,
          width: wd / k,
          color: path.stroke,
        });
        continue;
      }
      // A vertex is joined when a leg arrives and another leaves: every vertex of a closed run,
      // and all but the two ends of an open one.
      const joined = (v: number) => sp.closed || (v > 0 && v < n - 1);
      for (const [a, b] of segs) {
        const [ax, ay] = pts[a];
        const [bx, by] = pts[b];
        if (ax === bx && ay === by) continue;
        // The end of a leg along its own axis: past the join by half the width, or the butt end.
        const endAt = (v: number, coord: number, outward: number) => (joined(v) ? centre(coord) + outward * half : lattice(coord));
        if (ay === by) {
          const [lo, loV, hi, hiV] = ax < bx ? [ax, a, bx, b] : [bx, b, ax, a];
          const x0 = endAt(loV, lo, -1);
          const x1 = endAt(hiV, hi, 1);
          out.push({ kind: 'rect', part: path.part, orient: 'H', x: x0, y: centre(ay) - half, w: x1 - x0, h: 2 * half, color: path.stroke });
        } else {
          const [lo, loV, hi, hiV] = ay < by ? [ay, a, by, b] : [by, b, ay, a];
          const y0 = endAt(loV, lo, -1);
          const y1 = endAt(hiV, hi, 1);
          out.push({ kind: 'rect', part: path.part, orient: 'V', x: centre(ax) - half, y: y0, w: 2 * half, h: y1 - y0, color: path.stroke });
        }
      }
    }
  }
  return out;
}
