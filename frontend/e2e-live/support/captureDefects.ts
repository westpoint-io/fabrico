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
// cap, `<belt id>:band-<n>` for a belt tile's lane, `dot-<n>` for an item dot, `hover:<node id>:<side>`
// and `selection:<node id>:<side>` for a side of the hover ring or the selection outline,
// `rotate:<node id>` for the rotate handle's ring, `<node id>:alert-<side>` for a side of a faulted
// machine's alert ring), and why, with the widths that run measured.
//
// WHICH TAG. Fixed by property: outline-sides and glyph-strokes STRK-01 (even strokes at zoom 1 and
// boot zoom), fault-ring, belt-dash, overlay-rings and alert-ring STRK-02 (no stroke under one screen
// pixel, continuous at 0.5; the hover, selection, rotate and alert rings are on that requirement's
// list), rail-vs-outline, cap-in-cell and dot-in-cell STRK-03 (sizes from one table, no cap or dot
// wider than its cell), belt-band STRK-04 (a belt reads as a filled band one step off the board at
// every zoom).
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
 * lost machines 3 and 7, which read clean in the tile that measures them. 36 rows in all.
 *
 * Since the belt tread floors its band at one device pixel with both edges on whole device pixels,
 * the low-zoom tick draws one device row at zoom 0.25 and both belt-dash rows (zoom 0.25 at ratios
 * 1 and 1.1818) are gone. The belt-band row at ratio 1.1818, antialiasing on, zoom 1 is gone too:
 * that cell reads only the band once the tread's edges sit on whole device pixels. Before, the tread
 * drew 1.18 device px either side of the centre, so with antialiasing on its edge rows were partly
 * covered, and the measurer reads up to one pixel short of the tread. 33 rows in all.
 *
 * Since belt caps and collars take their size from the size table and no longer grow below zoom 1,
 * every cap-in-cell cell passes, the table bound at zooms 0.25, 0.5 and 0.75 and the band contrast
 * included, and all six cap rows (zoom 0.25 at every ratio) are gone. The smaller caps also stopped
 * hiding seven end tiles from the belt-band check: at ratio 1.1818 and zoom 0.25 those tiles read
 * the same band and rail blends on the lane row beside a rail as the rest, so both rows there
 * were copied again from that run, 31 tiles each. 27 rows in all. Widths are device px.
 *
 * The rings pass gave the hover ring, the selection outline, the rotate handle and the alert ring
 * their first captures, and overlay-rings and alert-ring grade them at 42 cells each. On the build
 * before any ring fix, 19 overlay-rings cells and 11 alert-ring cells fail, all on measured sides:
 * the hover ring is centred on the chassis's outer edge and drawn 1 world px wide, so beside the
 * chassis it shows on some sides and not others, with a fringe where antialiasing is on; the
 * selection outline and the alert ring scale with the board unfloored, so they read off the table
 * width at fractional quanta; and the rotate ring is 0.75 device px at zoom 0.5, with gaps. The
 * pass hovers machine 0 (the Source, its right side under its belt's plug), selects machine 5 (the
 * Rejects Sink, its top under its In belt's plug and its left under its fault nub, so its selection
 * is read on the right and bottom), and holds machine 1 (the Factory) faulted. 57 rows in all.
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
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-04',
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing as shipped, zoom 0.25: 31 of 31 straight tiles read 2 to 16 lane px (of 6 to 24 read per tile) off the band colour 0x2a2f3a, most often 0x373d48, 0x373c48, 0x383d49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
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
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.25: 31 of 31 straight tiles read 2 to 16 lane px (of 6 to 24 read per tile) off the band colour 0x2a2f3a, most often 0x373d48, 0x373c48, 0x383d49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the closing walk checks them on the real binary',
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
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: ['rotate:5'],
    why: "Ratio 1, antialiasing as shipped, zoom 0.5 (quantum 0.5), widths in device px. Machine 5's rotate handle ring: a gap in the ring on 6 of 29 rays; radial core 0 device px on some ray, under 1",
  },
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'shipped',
    zoom: 1,
    fixes: 'STRK-02',
    offenders: ['hover:0:top'],
    why: "Ratio 1, antialiasing as shipped, zoom 1 (quantum 1), widths in device px. The hover ring with machine 0's chassis, top: core 3, off the chassis outline's 3 plus 1 to plus the hover ring's 1 (4); core 3 against the other sides (top 3, bottom 4, left 4)",
  },
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['hover:0:left'],
    why: "Ratio 1, antialiasing as shipped, full-screen boot zoom (quantum 2.885), widths in device px. The hover ring with machine 0's chassis, left: core 10 against the other sides (top 11, bottom 11, left 10)",
  },
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 1, antialiasing on, boot zoom (quantum 1.303), widths in device px. The hover ring with machine 0's chassis, bottom: effective width 4.73, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5); effective widths spread 0.758 px, over 0.25 (top 5, bottom 4.73, left 5.488); grey fringe at zoom boot (fringe top 0, bottom 1, left 1). The hover ring with machine 0's chassis, left: effective width 5.488, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5); effective widths spread 0.758 px, over 0.25 (top 5, bottom 4.73, left 5.488); grey fringe at zoom boot (fringe top 0, bottom 1, left 1). Machine 5's selection outline, right: effective width 2.495, off the table width (3); grey fringe at zoom boot (fringe right 1, bottom 1). Machine 5's selection outline, bottom: effective width 2.745, off the table width (3); grey fringe at zoom boot (fringe right 1, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'on',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: ['rotate:5'],
    why: "Ratio 1, antialiasing on, zoom 0.5 (quantum 0.5), widths in device px. Machine 5's rotate handle ring: effective width 0.762 device px on some ray, under 1",
  },
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'on',
    zoom: 1,
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left'],
    why: "Ratio 1, antialiasing on, zoom 1 (quantum 1), widths in device px. The hover ring with machine 0's chassis, top: effective width 3.473, off the chassis outline's 3 plus 1 to plus the hover ring's 1 (4); grey fringe at zoom 1 (fringe top 1, bottom 1, left 1). The hover ring with machine 0's chassis, bottom: effective width 3.473, off the chassis outline's 3 plus 1 to plus the hover ring's 1 (4); grey fringe at zoom 1 (fringe top 1, bottom 1, left 1). The hover ring with machine 0's chassis, left: effective width 3.473, off the chassis outline's 3 plus 1 to plus the hover ring's 1 (4); grey fringe at zoom 1 (fringe top 1, bottom 1, left 1)",
  },
  {
    property: 'overlay-rings',
    dpr: 1,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 1, antialiasing on, full-screen boot zoom (quantum 2.885), widths in device px. The hover ring with machine 0's chassis, top: grey fringe at zoom fullscreen-boot (fringe top 1, bottom 0, left 1). The hover ring with machine 0's chassis, bottom: effective widths spread 0.816 px, over 0.25 (top 10.737, bottom 11, left 10.184). The hover ring with machine 0's chassis, left: effective widths spread 0.816 px, over 0.25 (top 10.737, bottom 11, left 10.184); grey fringe at zoom fullscreen-boot (fringe top 1, bottom 0, left 1). Machine 5's selection outline, right: effective width 5.745, off the table width (6); grey fringe at zoom fullscreen-boot (fringe right 1, bottom 1). Machine 5's selection outline, bottom: effective width 5.745, off the table width (6); grey fringe at zoom fullscreen-boot (fringe right 1, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['hover:0:left', 'selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing as shipped, boot zoom (quantum 1.54), widths in device px. The hover ring with machine 0's chassis, left: core 5, off the chassis outline's 5 plus 1 to plus the hover ring's 2 (6 to 7); core 5 against the other sides (top 6, bottom 6, left 5). Machine 5's selection outline, bottom: grey fringe at zoom boot (fringe right 0, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: ['rotate:5'],
    why: "Ratio 1.1818, antialiasing as shipped, zoom 0.5 (quantum 0.591), widths in device px. Machine 5's rotate handle ring: a gap in the ring on 3 of 30 rays; radial core 0 device px on some ray, under 1",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 1,
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing as shipped, zoom 1 (quantum 1.182), widths in device px. The hover ring with machine 0's chassis, top: core 4, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5). The hover ring with machine 0's chassis, bottom: core 5 against the other sides (top 4, bottom 5, left 4). The hover ring with machine 0's chassis, left: core 4, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5). Machine 5's selection outline, right: core 3, off the table width (2). Machine 5's selection outline, bottom: core 2 against the other sides (right 3, bottom 2); grey fringe at zoom 1 (fringe right 0, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing as shipped, full-screen boot zoom (quantum 3.41), widths in device px. Machine 5's selection outline, bottom: grey fringe at zoom fullscreen-boot (fringe right 0, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing on, boot zoom (quantum 1.54), widths in device px. The hover ring with machine 0's chassis, top: effective width 5.674, off the chassis outline's 5 plus 1 to plus the hover ring's 2 (6 to 7). The hover ring with machine 0's chassis, bottom: effective width 5.642, off the chassis outline's 5 plus 1 to plus the hover ring's 2 (6 to 7); grey fringe at zoom boot (fringe top 0, bottom 1, left 1). The hover ring with machine 0's chassis, left: effective width 5.438, off the chassis outline's 5 plus 1 to plus the hover ring's 2 (6 to 7); grey fringe at zoom boot (fringe top 0, bottom 1, left 1). Machine 5's selection outline, right: effective widths spread 0.268 px, over 0.25 (right 2.945, bottom 3.214). Machine 5's selection outline, bottom: effective widths spread 0.268 px, over 0.25 (right 2.945, bottom 3.214); grey fringe at zoom boot (fringe right 0, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: ['rotate:5'],
    why: "Ratio 1.1818, antialiasing on, zoom 0.5 (quantum 0.591), widths in device px. Machine 5's rotate handle ring: effective width 0.828 device px on some ray, under 1",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 1,
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing on, zoom 1 (quantum 1.182), widths in device px. The hover ring with machine 0's chassis, top: effective width 3.91, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5); effective widths spread 0.53 px, over 0.25 (top 3.91, bottom 4.389, left 4.44). The hover ring with machine 0's chassis, bottom: effective width 4.389, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5); grey fringe at zoom 1 (fringe top 0, bottom 1, left 1). The hover ring with machine 0's chassis, left: effective width 4.44, off the chassis outline's 4 plus 1 to plus the hover ring's 1 (5); grey fringe at zoom 1 (fringe top 0, bottom 1, left 1). Machine 5's selection outline, right: effective width 2.46, off the table width (2); grey fringe at zoom 1 (fringe right 1, bottom 2). Machine 5's selection outline, bottom: effective width 2.472, off the table width (2); grey fringe at zoom 1 (fringe right 1, bottom 2)",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing on, full-screen boot zoom (quantum 3.41), widths in device px. The hover ring with machine 0's chassis, top: effective widths spread 1.004 px, over 0.25 (top 11.418, bottom 12.422, left 11.705); grey fringe at zoom fullscreen-boot (fringe top 1, bottom 1, left 1). The hover ring with machine 0's chassis, bottom: effective widths spread 1.004 px, over 0.25 (top 11.418, bottom 12.422, left 11.705); grey fringe at zoom fullscreen-boot (fringe top 1, bottom 1, left 1). The hover ring with machine 0's chassis, left: grey fringe at zoom fullscreen-boot (fringe top 1, bottom 1, left 1). Machine 5's selection outline, right: effective width 6.713, off the table width (7); grey fringe at zoom fullscreen-boot (fringe right 2, bottom 2). Machine 5's selection outline, bottom: grey fringe at zoom fullscreen-boot (fringe right 2, bottom 2)",
  },
  {
    property: 'overlay-rings',
    dpr: 2,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['hover:0:bottom', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 2, antialiasing as shipped, boot zoom (quantum 2.605), widths in device px. The hover ring with machine 0's chassis, bottom: core 10 against the other sides (top 9, bottom 10, left 9). Machine 5's selection outline, right: core 6, off the table width (5). Machine 5's selection outline, bottom: core 5 against the other sides (right 6, bottom 5)",
  },
  {
    property: 'overlay-rings',
    dpr: 2,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['hover:0:left', 'selection:5:right', 'selection:5:bottom', 'selection:5:left'],
    why: "Ratio 2, antialiasing as shipped, full-screen boot zoom (quantum 5.771), widths in device px. The hover ring with machine 0's chassis, left: core 21 against the other sides (top 20, bottom 20, left 21). Machine 5's selection outline, right: core 11, off the table width (12). Machine 5's selection outline, bottom: core 11, off the table width (12). Machine 5's selection outline, left: core 12 against the other sides (right 11, bottom 11, left 12)",
  },
  {
    property: 'overlay-rings',
    dpr: 2,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom'],
    why: "Ratio 2, antialiasing on, boot zoom (quantum 2.605), widths in device px. The hover ring with machine 0's chassis, bottom: effective widths spread 0.75 px, over 0.25 (top 9, bottom 9.473, left 8.722); grey fringe at zoom boot (fringe top 0, bottom 1, left 1). The hover ring with machine 0's chassis, left: effective width 8.722, off the chassis outline's 8 plus 1 to plus the hover ring's 3 (9 to 11); effective widths spread 0.75 px, over 0.25 (top 9, bottom 9.473, left 8.722); grey fringe at zoom boot (fringe top 0, bottom 1, left 1). Machine 5's selection outline, right: grey fringe at zoom boot (fringe right 2, bottom 1). Machine 5's selection outline, bottom: grey fringe at zoom boot (fringe right 2, bottom 1)",
  },
  {
    property: 'overlay-rings',
    dpr: 2,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['hover:0:top', 'hover:0:bottom', 'hover:0:left', 'selection:5:right', 'selection:5:bottom', 'selection:5:left'],
    why: "Ratio 2, antialiasing on, full-screen boot zoom (quantum 5.771), widths in device px. The hover ring with machine 0's chassis, top: grey fringe at zoom fullscreen-boot (fringe top 1, bottom 0, left 1). The hover ring with machine 0's chassis, bottom: effective widths spread 0.73 px, over 0.25 (top 20.162, bottom 20, left 20.73). The hover ring with machine 0's chassis, left: effective widths spread 0.73 px, over 0.25 (top 20.162, bottom 20, left 20.73); grey fringe at zoom fullscreen-boot (fringe top 1, bottom 0, left 1). Machine 5's selection outline, right: effective width 11.498, off the table width (12); grey fringe at zoom fullscreen-boot (fringe right 2, bottom 2, left 1). Machine 5's selection outline, bottom: effective width 11.498, off the table width (12); grey fringe at zoom fullscreen-boot (fringe right 2, bottom 2, left 1). Machine 5's selection outline, left: effective width 11.497, off the table width (12); grey fringe at zoom fullscreen-boot (fringe right 2, bottom 2, left 1)",
  },
  {
    property: 'alert-ring',
    dpr: 1,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1, antialiasing as shipped, boot zoom (quantum 1.303), widths in device px. Machine 1's alert ring, top: core 2, off the table width (3). Machine 1's alert ring, right: core 2, off the table width (3). Machine 1's alert ring, bottom: core 2, off the table width (3). Machine 1's alert ring, left: core 2, off the table width (3)",
  },
  {
    property: 'alert-ring',
    dpr: 1,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1, antialiasing on, boot zoom (quantum 1.303), widths in device px. Machine 1's alert ring, top: effective width 2.739, off the table width (3). Machine 1's alert ring, right: effective width 2.494, off the table width (3). Machine 1's alert ring, bottom: effective width 2.494, off the table width (3). Machine 1's alert ring, left: effective width 2.494, off the table width (3)",
  },
  {
    property: 'alert-ring',
    dpr: 1,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1, antialiasing on, full-screen boot zoom (quantum 2.885), widths in device px. Machine 1's alert ring, top: effective width 5.73, off the table width (6). Machine 1's alert ring, right: effective width 5.73, off the table width (6). Machine 1's alert ring, bottom: effective width 5.73, off the table width (6). Machine 1's alert ring, left: effective width 5.73, off the table width (6)",
  },
  {
    property: 'alert-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 1,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1.1818, antialiasing as shipped, zoom 1 (quantum 1.182), widths in device px. Machine 1's alert ring, top: core 3, off the table width (2). Machine 1's alert ring, right: core 2 against the other sides (top 3, right 2, bottom 2, left 3). Machine 1's alert ring, bottom: core 2 against the other sides (top 3, right 2, bottom 2, left 3). Machine 1's alert ring, left: core 3, off the table width (2)",
  },
  {
    property: 'alert-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['1:alert-bottom'],
    why: "Ratio 1.1818, antialiasing on, boot zoom (quantum 1.54), widths in device px. Machine 1's alert ring, bottom: effective widths spread 0.332 px, over 0.25 (top 3.217, right 3.225, bottom 2.893, left 3.225)",
  },
  {
    property: 'alert-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 0.5,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom'],
    why: "Ratio 1.1818, antialiasing on, zoom 0.5 (quantum 0.591), widths in device px. Machine 1's alert ring, top: effective width 0.973 device px on some line, under 1. Machine 1's alert ring, right: effective width 0.942 device px on some line, under 1. Machine 1's alert ring, bottom: effective width 0.892 device px on some line, under 1",
  },
  {
    property: 'alert-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: 1,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1.1818, antialiasing on, zoom 1 (quantum 1.182), widths in device px. Machine 1's alert ring, top: effective width 2.432, off the table width (2). Machine 1's alert ring, right: effective width 2.477, off the table width (2). Machine 1's alert ring, bottom: effective width 2.473, off the table width (2). Machine 1's alert ring, left: effective widths spread 0.273 px, over 0.25 (top 2.432, right 2.477, bottom 2.473, left 2.204)",
  },
  {
    property: 'alert-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1.1818, antialiasing on, full-screen boot zoom (quantum 3.41), widths in device px. Machine 1's alert ring, top: effective width 6.702, off the table width (7). Machine 1's alert ring, right: effective width 6.669, off the table width (7). Machine 1's alert ring, bottom: effective width 6.661, off the table width (7). Machine 1's alert ring, left: effective widths spread 0.286 px, over 0.25 (top 6.702, right 6.669, bottom 6.661, left 6.947)",
  },
  {
    property: 'alert-ring',
    dpr: 2,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 2, antialiasing as shipped, boot zoom (quantum 2.605), widths in device px. Machine 1's alert ring, top: core 5 against the other sides (top 5, right 6, bottom 6, left 5). Machine 1's alert ring, right: core 6, off the table width (5). Machine 1's alert ring, bottom: core 6, off the table width (5). Machine 1's alert ring, left: core 5 against the other sides (top 5, right 6, bottom 6, left 5)",
  },
  {
    property: 'alert-ring',
    dpr: 2,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 2, antialiasing as shipped, full-screen boot zoom (quantum 5.771), widths in device px. Machine 1's alert ring, top: core 11, off the table width (12). Machine 1's alert ring, right: core 12 against the other sides (top 11, right 12, bottom 11, left 11). Machine 1's alert ring, bottom: core 11, off the table width (12). Machine 1's alert ring, left: core 11, off the table width (12)",
  },
  {
    property: 'alert-ring',
    dpr: 2,
    aa: 'on',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 2, antialiasing on, full-screen boot zoom (quantum 5.771), widths in device px. Machine 1's alert ring, top: effective width 11.463, off the table width (12). Machine 1's alert ring, right: effective width 11.463, off the table width (12). Machine 1's alert ring, bottom: effective width 11.463, off the table width (12). Machine 1's alert ring, left: effective width 11.463, off the table width (12)",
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
