import type { Grade } from './boardMeasure';
import {
  FRACTIONAL_DPR,
  FULLSCREEN_BOOT_ZOOM,
  cellTitle,
  gradingCells,
  type AaSetting,
  type CaptureCell,
  type CaptureZoom,
  type PropertyId,
} from './captureMatrix';

// captureDefects.ts - the board capture set's declared expected failures, and the rule that lets a
// declared grading test stand as an expected failure.
//
// WHAT A ROW IS. The capture set grades the board as it is drawn today, and some of what it measures
// is a known defect that a later change is meant to fix. Each row here names one grading cell (a
// property at one pixel ratio, antialiasing setting and zoom), the requirement whose fix makes it
// pass (STRK-01 to STRK-04), the offenders a measured run at the revision that added the
// row found in that cell (the grader's keys: `<node id>:<side>` for an outline side,
// `<node id>:leg-<n>` for a glyph leg, `<node id>:fault-<port>` for a fault ring,
// `<belt id>:tile-<n>` for a belt tile's dash, `<belt id>:rail` and `<belt id>:collar-<n>` for an end
// cap, `<belt id>:band-<n>` for a belt tile's lane), and why, with the widths that run measured.
//
// WHICH TAG. Fixed by property: outline-sides and glyph-strokes STRK-01 (even strokes at zoom 1 and
// boot zoom), fault-ring and belt-dash STRK-02 (no stroke under one screen pixel, continuous at 0.5),
// rail-vs-outline and cap-in-cell STRK-03 (sizes from one table, no cap wider than its cell), belt-band
// STRK-04 (a belt reads as a filled band one step off the board at every zoom).
//
// WHAT A ROW DOES. A declared grading test keeps CI green while it fails on exactly the offenders
// its row names. If it starts passing, Playwright reports it as an unexpected pass and CI goes red,
// so the change that fixes the defect has to remove the row. Anything else is a plain failure, never
// a declared one: a crash, a missing manifest entry, a side that wasn't measured, a machine no tile
// held whole, a declared offender that stopped failing while the cell still fails, or an offender
// the row doesn't name. `runGradeCell` reaches the expected-failure mark (the spec's `test.fail()`)
// only after `checkDeclared` finds the failure is exactly the declared one, so for any of those the
// test is still expected to pass and is reported as failed.
//
// HOW ROWS ARE ADDED. Only from a measured run: run `npm run e2e:capture` with the row absent, read
// the failing cell's offenders and widths from its report, and copy them in. A row is never written
// from a research note or from the checker's report alone. `board-grade.capture.ts` refuses to
// collect when a row matches no grading cell or two rows match one cell, so a stale row can't sit
// here unnoticed.

export interface DeclaredDefect {
  property: PropertyId;
  dpr: number;
  aa: AaSetting;
  zoom: CaptureZoom;
  fixes: 'STRK-01' | 'STRK-02' | 'STRK-03' | 'STRK-04';
  /** The offender keys the measured run found in this cell, every one a measured side. */
  offenders: readonly string[];
  /** Why the cell fails, with the widths the measured run read. */
  why: string;
}

/**
 * The rows, measured by `npm run e2e:capture` at the revisions that added them. Outline sides (plan
 * 107-06): 16 of the 18 cells fail; ratio 1 and ratio 2 at zoom 1 with antialiasing as shipped pass.
 * Glyph legs, fault rings, belt dash, rails and caps (plan 107-07): 14 of 18 glyph cells, 10 of 42
 * fault-ring cells, 2 of 48 belt-dash cells, 2 of 42 rail cells and 6 of 48 cap cells fail. Since
 * review 107 CR-01 the grey-fringe half of STRK-01 is graded with antialiasing as shipped too, and
 * the rule follows the live WebGL context's `antialias`: at ratio 1.1818 the shipped boot and
 * full-screen boot cells read a 1 px fringe on unantialiased strokes, so 15 of 18 glyph cells now
 * fail (the shipped boot-zoom glyph cell at 1.1818 is new) and two outline rows and one more glyph
 * row name more offenders. That came to 51 rows.
 *
 * Since machine outlines draw as four rects on whole device pixels and the camera translate is
 * snapped to whole device pixels, the outline grader also holds each side to the size table's width.
 * Every outline cell at ratios 1 and 2 passes and its row is gone, as are both rail-vs-outline rows,
 * two fault-ring rows and three glyph rows. Four outline rows stay, all at ratio 1.1818 at boot and
 * full-screen boot zoom, where every side reads the table's width and only a Chromium-only fringe
 * fails. The glyph, fault-ring and belt-dash rows whose offenders moved with the snap were copied
 * again from that run. 32 rows in all.
 *
 * Since glyph legs draw as filled rects on whole device pixels at the size table's width, rebuilt
 * per quantum, and the glyph grader holds each leg to that width, every glyph cell at ratios 1 and
 * 2 and at ratio 1.1818 zoom 1 passes and its row is gone. Four glyph rows stay, at ratio 1.1818
 * boot and full-screen boot, antialiasing as shipped and on, where every leg reads the table's
 * width and only a Chromium-only fringe fails.
 *
 * Since the fault ring draws at least 1.5 device px wide on a centre snapped to a whole device pixel,
 * no fault ring has a gap and every one is at least one device pixel wide with antialiasing on, so
 * the rows at zoom 0.75 and 1 with antialiasing on and the ratio-2 row are gone. Five stay: three at
 * zoom 0.5 where the hole closes on the rays at 45 degrees (the nub's radii, not the stroke; one of
 * them, ratio 1 as shipped, passed before only because its ring drew 0.625 device px wide, under
 * the floor), and two at ratio 1.1818 as shipped where one ring reads pixels only the page's
 * compositing blends. 21 rows in all.
 *
 * Since a belt's lane is filled with `ramp[1]`, every belt-band cell at ratios 1 and 2 passes, and
 * ratio 1.1818 as shipped at zoom 1. The other 15 ratio-1.1818 cells are declared: each failing tile
 * reads blends of the band and the rail ink on the lane row beside a rail, from the page's
 * compositing, with no board-coloured column and no unmeasured tile. The status strip under the
 * toolbar is chrome for the tile picker now, so the two ratio-1.1818 full-screen boot outline rows
 * lost machines 3 and 7, which read clean in the tile that measures them. 36 rows in all. Widths
 * are device px.
 */
export const DECLARED_DEFECTS: readonly DeclaredDefect[] = [
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-01',
    offenders: [
      '1:bottom',
      '2:bottom',
      '3:right', '3:left',
      '4:bottom',
      '5:bottom',
      '6:bottom',
      '9:right', '9:left',
      '10:top', '10:right', '10:bottom', '10:left',
      '29:bottom',
      '30:top', '30:bottom',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, boot zoom (scale 1.3028): every machine reads the same core on all four sides, 5 device px, the width the size table gives at this quantum. 16 sides on 10 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 3 right, machine 3 left, machine 4 bottom, machine 5 bottom, machine 6 bottom, machine 9 right, machine 9 left, machine 10 top, machine 10 right, machine 10 bottom, machine 10 left, machine 29 bottom, machine 30 top, machine 30 bottom. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real WebKitGTK binary read these sides with no fringe; the closing walk re-checks them on the real binary at this ratio',
  },
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    offenders: [
      '1:bottom',
      '2:bottom',
      '5:bottom',
      '9:right', '9:left',
      '10:top', '10:right', '10:bottom', '10:left',
      '29:top', '29:bottom',
      '30:top', '30:bottom',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, full-screen boot zoom (scale 2.8853): every machine reads the same core on all four sides, 10 device px, the width the size table gives at this quantum. 13 sides on 7 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 5 bottom, machine 9 right, machine 9 left, machine 10 top, machine 10 right, machine 10 bottom, machine 10 left, machine 29 top, machine 29 bottom, machine 30 top, machine 30 bottom. Machines 3 and 7 read no fringe since the tile that measures them is clear of the status strip. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real WebKitGTK binary read these sides with no fringe; the closing walk re-checks them on the real binary at this ratio',
  },
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-01',
    offenders: [
      '1:bottom',
      '2:bottom',
      '3:right',
      '4:bottom',
      '5:bottom',
      '6:bottom',
      '9:right',
      '10:right', '10:bottom',
      '29:bottom',
      '30:bottom',
    ],
    why: 'ratio 1.1818, antialiasing on, boot zoom (scale 1.3028): every machine reads the same core on all four sides, 5 device px, the width the size table gives at this quantum. 11 sides on 10 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 3 right, machine 4 bottom, machine 5 bottom, machine 6 bottom, machine 9 right, machine 10 right, machine 10 bottom, machine 29 bottom, machine 30 bottom. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real WebKitGTK binary read these sides with no fringe; the closing walk re-checks them on the real binary at this ratio',
  },
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    offenders: [
      '1:bottom',
      '2:bottom',
      '5:bottom',
      '9:right',
      '10:right', '10:bottom',
      '29:bottom',
      '30:bottom',
    ],
    why: 'ratio 1.1818, antialiasing on, full-screen boot zoom (scale 2.8853): every machine reads the same core on all four sides, 10 device px, the width the size table gives at this quantum. 8 sides on 7 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 5 bottom, machine 9 right, machine 10 right, machine 10 bottom, machine 29 bottom, machine 30 bottom. Machines 3 and 7 read no fringe since the tile that measures them is clear of the status strip. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real WebKitGTK binary read these sides with no fringe; the closing walk re-checks them on the real binary at this ratio',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-01',
    offenders: [
      '1:leg-6', '1:leg-13',
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, boot zoom (scale 1.3028): every leg of both Factory glyphs reads the same core, 3 device px, the width the size table gives a 2u stroke at this quantum. 10 legs carry a 1 px grey fringe: machine 1 legs 6 and 13; machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The closing walk re-checks these legs on the real WebKitGTK binary at this ratio',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    offenders: [
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, full-screen boot zoom (scale 2.8853): every leg of both Factory glyphs reads the same core, 7 device px, the width the size table gives a 2u stroke at this quantum. 8 legs carry a 1 px grey fringe: machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The closing walk re-checks these legs on the real WebKitGTK binary at this ratio',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-01',
    offenders: [
      '1:leg-6', '1:leg-13',
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing on, boot zoom (scale 1.3028): every leg of both Factory glyphs reads the same core, 3 device px, the width the size table gives a 2u stroke at this quantum. 10 legs carry a 1 px grey fringe: machine 1 legs 6 and 13; machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The closing walk re-checks these legs on the real WebKitGTK binary at this ratio',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    offenders: [
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing on, full-screen boot zoom (scale 2.8853): every leg of both Factory glyphs reads the same core, 7 device px, the width the size table gives a 2u stroke at this quantum. 8 legs carry a 1 px grey fringe: machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The closing walk re-checks these legs on the real WebKitGTK binary at this ratio',
  },
  {
    property: 'fault-ring',
    dpr: 1,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: [
      '3:fault-1', '4:fault-1', '5:fault-1', '7:fault-4', '9:fault-1', '10:fault-1', '30:fault-2',
    ],
    why: 'ratio 1, antialiasing as shipped, zoom 0.5: 7 bare fault rings keep the hole on every ray but the two at 45 degrees (the hole is filled on 2 of 17 rays, 2 of 14 on machine 30), with no gap and a radial core of 1 device px on every ray. The ring is drawn 1.5 device px wide, the curved-stroke floor, around radius 2.5 device px, with a core 1 device px in radius, both centred on a pixel corner. On the rays at 45 degrees the next pixel past the core is already inside the ring, so no floor pixel shows between them there. That is the nub radii at this zoom, not the stroke width: any ring of at least one device pixel closes the hole on those rays, and the nub sizes are unchanged this phase. The closing plan reports it as open',
  },
  {
    property: 'fault-ring',
    dpr: 1,
    aa: 'on',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: [
      '3:fault-1', '4:fault-1', '5:fault-1', '7:fault-4', '9:fault-1', '10:fault-1', '30:fault-2',
    ],
    why: 'ratio 1, antialiasing on, zoom 0.5: 7 bare fault rings fail on the hole alone, with no gap and an effective width of 1.502 device px on every ray: the hole is filled on 10 of 17 rays (8 of 14 on machine 30), where the antialiased ring and core blend over the one-pixel hole. The ring is drawn 1.5 device px wide, the curved-stroke floor, around radius 2.5 device px, with a core 1 device px in radius, both centred on a pixel corner. On the rays at 45 degrees the next pixel past the core is already inside the ring, so no floor pixel shows between them there. That is the nub radii at this zoom, not the stroke width: any ring of at least one device pixel closes the hole on those rays, and the nub sizes are unchanged this phase. The closing plan reports it as open',
  },
  {
    property: 'fault-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: [
      '5:fault-1',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.5: machine 5 port 1 reads a radial core of 0 device px on some ray, with no gap, the hole kept and an effective width of 0.979 device px; the other six rings read a core of 1. The ring reads pixels blended between the ring ink and the floor although the WebGL context is unantialiased, which only the page compositing the 1600.11 CSS px canvas at this ratio can produce; every ring at ratios 1 and 2 reads a core of at least 1 at the same zoom. The closing walk re-checks it on the real WebKitGTK binary at this ratio',
  },
  {
    property: 'fault-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.75,
    fixes: 'STRK-02',
    offenders: [
      '30:fault-2',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.75: machine 30 port 2 reads a radial core of 0 device px on some ray in the first tile, with no gap, the hole kept and an effective width of 1.034 device px; every other ring reads a core of 1. The ring reads pixels blended between the ring ink and the floor although the WebGL context is unantialiased, which only the page compositing the 1600.11 CSS px canvas at this ratio can produce; every ring at ratios 1 and 2 reads a core of at least 1 at the same zoom. The closing walk re-checks it on the real WebKitGTK binary at this ratio',
  },
  {
    property: 'fault-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: [
      '3:fault-1', '4:fault-1', '7:fault-4', '9:fault-1', '10:fault-1', '30:fault-2',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.5: 6 bare fault rings fail on the hole alone, filled on 2 of 17 rays each (the rays at 45 degrees), with no gap and effective widths of 1.547 to 1.618 device px; machine 5 passes. The ring is drawn 1.5 device px wide, the curved-stroke floor, around radius 2.5 device px, with a core 1 device px in radius, both centred on a pixel corner. On the rays at 45 degrees the next pixel past the core is already inside the ring, so no floor pixel shows between them there. That is the nub radii at this zoom, not the stroke width: any ring of at least one device pixel closes the hole on those rays, and the nub sizes are unchanged this phase. The closing plan reports it as open',
  },
  {
    property: 'belt-dash',
    dpr: 1,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-02',
    offenders: [
      '20:tile-2', '21:tile-1', '22:tile-1', '25:tile-2', '25:tile-3', '26:tile-1', '26:tile-2', '26:tile-3',
      '27:tile-1', '28:tile-1', '28:tile-3',
    ],
    why: 'ratio 1, antialiasing as shipped, zoom 0.25: 11 straight tiles show no tick or a broken one (below the tread detail cut each tile draws one tick 16 world px long), dark px of the px read: belt 20 tile 2 1 of 1; belt 21 tile 1 1 of 1; belt 22 tile 1 1 of 1; belt 25 tile 2 1 of 1; belt 25 tile 3 1 of 1; belt 26 tile 1 1 of 1; belt 26 tile 2 1 of 1; belt 26 tile 3 1 of 1; belt 27 tile 1 1 of 1; belt 28 tile 1 1 of 1; belt 28 tile 3 1 of 1',
  },
  {
    property: 'belt-dash',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-02',
    offenders: [
      '20:tile-2',
      '21:tile-1',
      '22:tile-1',
      '25:tile-2', '25:tile-3',
      '26:tile-1', '26:tile-2', '26:tile-3',
      '27:tile-1',
      '28:tile-1', '28:tile-3',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.25: 11 straight tiles fail with the camera translate on whole device pixels (device px): belt 20 tile 2 (cell 12,2, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 21 tile 1 (cell 12,4, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 22 tile 1 (cell 5,6, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 25 tile 2 (cell 17,3, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 25 tile 3 (cell 18,3, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 26 tile 1 (cell 21,0, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 26 tile 2 (cell 22,0, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 26 tile 3 (cell 23,0, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 27 tile 1 (cell 23,3, tick): 1 gap in the tick, the longest 2 px (2 px read); belt 28 tile 1 (cell 22,5, tick): 1 gap in the tick, the longest 1 px (1 px read); belt 28 tile 3 (cell 23,6, tick): 1 gap in the tick, the longest 2 px (2 px read)',
  },
  {
    property: 'cap-in-cell',
    dpr: 1,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-03',
    offenders: [
      '18:collar-0', '18:collar-1', '19:collar-0', '19:collar-1', '20:collar-0', '20:collar-1', '21:collar-0', '21:collar-1',
      '22:collar-0', '22:collar-1', '23:collar-0', '23:collar-1', '24:collar-0', '24:collar-1', '25:collar-0', '25:collar-1',
      '26:collar-0', '26:collar-1', '27:collar-0', '27:collar-1', '28:collar-0', '28:collar-1',
    ],
    why: 'ratio 1, antialiasing as shipped, zoom 0.25: 22 belt end caps are wider than their 8 px cell (11 x 12 px, 4 x 15 px, 4 x 14 px, 3 x 17 px)',
  },
  {
    property: 'cap-in-cell',
    dpr: 1,
    aa: 'on',
    zoom: 0.25,
    fixes: 'STRK-03',
    offenders: [
      '18:collar-0', '18:collar-1', '19:collar-0', '19:collar-1', '20:collar-0', '20:collar-1', '21:collar-0', '21:collar-1',
      '22:collar-0', '22:collar-1', '23:collar-0', '23:collar-1', '24:collar-0', '24:collar-1', '25:collar-0', '25:collar-1',
      '26:collar-0', '26:collar-1', '27:collar-0', '27:collar-1', '28:collar-0', '28:collar-1',
    ],
    why: 'ratio 1, antialiasing on, zoom 0.25: 22 belt end caps are wider than their 8 px cell (11 x 12 px, 5 x 15 px, 3 x 14 px, 2 x 17 px, 1 x 13 px)',
  },
  {
    property: 'cap-in-cell',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-03',
    offenders: [
      '18:collar-0', '18:collar-1', '19:collar-0', '19:collar-1', '20:collar-0', '20:collar-1', '21:collar-0', '21:collar-1',
      '22:collar-0', '22:collar-1', '23:collar-0', '23:collar-1', '24:collar-0', '24:collar-1', '25:collar-0', '25:collar-1',
      '26:collar-0', '26:collar-1', '27:collar-0', '27:collar-1', '28:collar-0', '28:collar-1',
    ],
    why: 'ratio 1.18, antialiasing as shipped, zoom 0.25: 22 belt end caps are wider than their 9.454 px cell (12 x 14 px, 5 x 17 px, 4 x 18 px, 1 x 21 px)',
  },
  {
    property: 'cap-in-cell',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.25,
    fixes: 'STRK-03',
    offenders: [
      '18:collar-0', '18:collar-1', '19:collar-0', '19:collar-1', '20:collar-0', '20:collar-1', '21:collar-0', '21:collar-1',
      '22:collar-0', '22:collar-1', '23:collar-0', '23:collar-1', '24:collar-0', '24:collar-1', '25:collar-0', '25:collar-1',
      '26:collar-0', '26:collar-1', '27:collar-0', '27:collar-1', '28:collar-0', '28:collar-1',
    ],
    why: 'ratio 1.18, antialiasing on, zoom 0.25: 22 belt end caps are wider than their 9.454 px cell (11 x 14 px, 4 x 18 px, 4 x 17 px, 1 x 13 px, 1 x 19 px, 1 x 21 px)',
  },
  {
    property: 'cap-in-cell',
    dpr: 2,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-03',
    offenders: [
      '18:collar-0', '18:collar-1', '19:collar-0', '19:collar-1', '20:collar-0', '20:collar-1', '21:collar-0', '21:collar-1',
      '22:collar-0', '22:collar-1', '23:collar-0', '23:collar-1', '24:collar-0', '24:collar-1', '25:collar-0', '25:collar-1',
      '26:collar-0', '26:collar-1', '27:collar-0', '27:collar-1', '28:collar-0', '28:collar-1',
    ],
    why: 'ratio 2, antialiasing as shipped, zoom 0.25: 22 belt end caps are wider than their 16 px cell (12 x 23 px, 8 x 26 px, 1 x 19 px, 1 x 29 px)',
  },
  {
    property: 'cap-in-cell',
    dpr: 2,
    aa: 'on',
    zoom: 0.25,
    fixes: 'STRK-03',
    offenders: [
      '18:collar-0', '18:collar-1', '19:collar-0', '19:collar-1', '20:collar-0', '20:collar-1', '21:collar-0', '21:collar-1',
      '22:collar-0', '22:collar-1', '23:collar-0', '23:collar-1', '24:collar-0', '24:collar-1', '25:collar-0', '25:collar-1',
      '26:collar-0', '26:collar-1', '27:collar-0', '27:collar-1', '28:collar-0', '28:collar-1',
    ],
    why: 'ratio 2, antialiasing on, zoom 0.25: 22 belt end caps are wider than their 16 px cell (9 x 24 px, 7 x 26 px, 3 x 23 px, 1 x 28 px, 1 x 27 px, 1 x 29 px)',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '21:band-0', '21:band-1',
      '22:band-1', '23:band-0', '23:band-1', '24:band-0', '24:band-1', '25:band-2', '25:band-3', '25:band-4',
      '26:band-0', '26:band-1', '26:band-2', '26:band-3', '27:band-0', '27:band-1', '28:band-1', '28:band-3',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.25: 24 of 24 straight tiles read 1 to 10 lane px (of 4 to 24 read per tile) off the band colour 0x2a2f3a, most often 0x373d48, 0x373c48, 0x383d49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.5: 31 of 31 straight tiles read 10 to 32 lane px (of 62 to 176 read per tile) off the band colour 0x2a2f3a, most often 0x3a3f4b, 0x393e4a, 0x343945, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.75,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '27:band-0',
      '28:band-1',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.75: 25 of 31 straight tiles read 23 to 50 lane px (of 190 to 420 read per tile) off the band colour 0x2a2f3a, most often 0x3d434f, 0x3c414d, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 2,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '20:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 2: 6 of 31 straight tiles read 75 to 76 lane px (of 1924 to 2888 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x333844, 0x363b47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 4,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-4', '21:band-0', '21:band-1',
      '21:band-2', '22:band-0', '22:band-1', '22:band-2', '24:band-0', '24:band-1', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 4: 20 of 31 straight tiles read 151 to 248 lane px (of 7228 to 11248 read per tile) off the band colour 0x2a2f3a, most often 0x393e4a, 0x333843, 0x323843, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '23:band-0', '23:band-1', '24:band-0', '24:band-1', '25:band-2', '25:band-3',
      '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3', '26:band-4', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, boot zoom: 28 of 31 straight tiles read 57 to 82 lane px (of 632 to 1100 read per tile) off the band colour 0x2a2f3a, most often 0x373c48, 0x343945, 0x383e49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '21:band-0', '21:band-1', '21:band-2',
      '22:band-2', '25:band-2', '25:band-3', '25:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1',
      '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, full-screen boot zoom: 18 of 31 straight tiles read 1 to 110 lane px (of 4028 to 5940 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x353b46, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.25,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '21:band-0', '21:band-1',
      '22:band-1', '23:band-0', '23:band-1', '24:band-0', '24:band-1', '25:band-2', '25:band-3', '25:band-4',
      '26:band-0', '26:band-1', '26:band-2', '26:band-3', '27:band-0', '27:band-1', '28:band-1', '28:band-3',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.25: 24 of 24 straight tiles read 1 to 12 lane px (of 4 to 24 read per tile) off the band colour 0x2a2f3a, most often 0x373d48, 0x373c48, 0x383d49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.5,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.5: 31 of 31 straight tiles read 9 to 31 lane px (of 62 to 176 read per tile) off the band colour 0x2a2f3a, most often 0x3a3f4b, 0x393e4a, 0x3a404c, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.75,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '27:band-0',
      '28:band-1',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.75: 25 of 31 straight tiles read 23 to 50 lane px (of 190 to 420 read per tile) off the band colour 0x2a2f3a, most often 0x3d434f, 0x3c414d, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 1,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 1: 31 of 31 straight tiles read 10 to 48 lane px (of 422 to 760 read per tile) off the band colour 0x2a2f3a, most often 0x4b515e, 0x4b515d, 0x505663, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 2,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '20:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 2: 6 of 31 straight tiles read 76 lane px (of 1924 to 2888 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x333844, 0x363b47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 4,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-4', '21:band-0', '21:band-1',
      '21:band-2', '22:band-0', '22:band-1', '22:band-2', '24:band-0', '24:band-1', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 4: 20 of 31 straight tiles read 151 to 246 lane px (of 7228 to 11248 read per tile) off the band colour 0x2a2f3a, most often 0x393e4a, 0x323843, 0x333843, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '23:band-0', '23:band-1', '24:band-0', '24:band-1', '25:band-2', '25:band-3',
      '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3', '26:band-4', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, boot zoom: 28 of 31 straight tiles read 49 to 77 lane px (of 632 to 1100 read per tile) off the band colour 0x2a2f3a, most often 0x373c48, 0x343945, 0x383e49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '21:band-0', '21:band-1', '21:band-2',
      '25:band-2', '25:band-3', '25:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3',
      '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, full-screen boot zoom: 17 of 31 straight tiles read 109 to 176 lane px (of 4028 to 5940 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x353b46, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
  },
];

function sameCell(row: DeclaredDefect, property: PropertyId, cell: CaptureCell): boolean {
  return row.property === property && row.dpr === cell.dpr && row.aa === cell.aa && row.zoom === cell.zoom;
}

/** The row declaring this cell, if any. */
export function declaredDefect(property: PropertyId, cell: CaptureCell): DeclaredDefect | undefined {
  return DECLARED_DEFECTS.find((row) => sameCell(row, property, cell));
}

/**
 * Throws when a row matches no grading cell of its property, or two rows match one cell. The
 * grading spec calls this at collection time, so either mistake stops the run before any test.
 */
export function assertDeclaredRowsMatchCells(rows: readonly DeclaredDefect[] = DECLARED_DEFECTS): void {
  const problems: string[] = [];
  for (const row of rows) {
    const cells = gradingCells(row.property).filter((cell) => sameCell(row, row.property, cell));
    const label = cellTitle(row.property, row);
    if (cells.length === 0) problems.push(`the row for ${label} matches no grading cell`);
    const twins = rows.filter((other) => other !== row && sameCell(other, row.property, row));
    if (twins.length > 0) problems.push(`${twins.length + 1} rows declare ${label}`);
  }
  if (problems.length > 0) throw new Error(`captureDefects.ts: ${[...new Set(problems)].join('; ')}`);
}

/**
 * Why `result` is not exactly the failure `row` declares: one reason for each offender that wasn't
 * measured, each row key the result doesn't hold, and each result key the row doesn't name. An empty
 * list means the cell fails on exactly its declared offenders, all of them measured.
 */
export function checkDeclared(row: DeclaredDefect, result: Grade): string[] {
  const reasons: string[] = [];
  const keys = new Set(result.offenders.map((o) => o.key));
  const declared = new Set(row.offenders);
  for (const o of result.offenders) if (o.unmeasured) reasons.push(`${o.key} was not measured, so this cell can't be judged against its row: ${o.text}`);
  for (const k of row.offenders) if (!keys.has(k)) reasons.push(`${k} is declared but no longer fails`);
  for (const o of result.offenders) if (!declared.has(o.key)) reasons.push(`${o.key} fails but the row doesn't declare it: ${o.text}`);
  return reasons;
}

/**
 * Grade one cell. Framework-free, so the unit tests drive the same code the grading spec runs.
 *
 * `grade(cell)` reads the manifest and grades; it throws when the manifest or the cell's entry is
 * missing or unreadable, and that throw comes out of here unchanged. With a row: a cell with no
 * offenders reaches `markExpectedFailure` and returns, so the spec's `test.fail()` reports the pass
 * and the row has to go; otherwise any reason from `checkDeclared` is thrown before the mark, and
 * only an exact match reaches it. Last, a cell with offenders throws its explanation.
 */
export function runGradeCell(
  cell: CaptureCell,
  row: DeclaredDefect | undefined,
  grade: (cell: CaptureCell) => Grade,
  markExpectedFailure: () => void,
): void {
  const result = grade(cell);
  if (row !== undefined) {
    if (result.offenders.length === 0) {
      markExpectedFailure();
      return;
    }
    const reasons = checkDeclared(row, result);
    if (reasons.length > 0) {
      throw new Error(`${cellTitle(row.property, cell)} is declared under ${row.fixes} but doesn't fail the way its row says:\n  ${reasons.join('\n  ')}\n${result.explain}`);
    }
    markExpectedFailure();
  }
  if (result.offenders.length > 0) throw new Error(result.explain);
}
