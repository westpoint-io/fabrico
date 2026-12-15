import type { FailKind, Grade } from './boardMeasure';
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
// row found in that cell, the kinds of failure the row explains (`FailKind` in boardMeasure.ts:
// `fringe`, `width`, `floor`, `gap`, `hole`, `blend`, `colour`, `seam`, `size`, `contrast`), and
// why, with the widths that run measured. The offender keys are the grader's: `<node id>:<side>` for an outline side,
// `<node id>:leg-<n>` for a glyph leg, `<node id>:fault-<port>` for a fault ring,
// `<belt id>:tile-<n>` for a belt tile's dash, `<belt id>:rail` and `<belt id>:collar-<n>` for an end
// cap, `<belt id>:band-<n>` for a belt tile's lane, `dot-<n>` for an item dot, `hover:<node id>:<side>`
// and `selection:<node id>:<side>` for a side of the hover ring or the selection outline,
// `rotate:<node id>` for the rotate handle's ring, `<node id>:alert-<side>` for a side of a faulted
// machine's alert ring.
//
// WHICH TAG. Fixed by property: outline-sides and glyph-strokes STRK-01 (even strokes at zoom 1 and
// boot zoom), fault-ring, belt-dash, overlay-rings and alert-ring STRK-02 (no stroke under one screen
// pixel, continuous at 0.5; the hover, selection, rotate and alert rings are on that requirement's
// list), rail-vs-outline, cap-in-cell and dot-in-cell STRK-03 (sizes from one table, no cap or dot
// wider than its cell), belt-band STRK-04 (a belt reads as a filled band one step off the board at
// every zoom).
//
// WHAT A ROW DOES. A declared grading test keeps CI green while it fails on exactly the offenders
// its row names, each for a kind of failure the row names. If it starts passing, Playwright reports
// it as an unexpected pass and CI goes red, so the change that fixes the defect has to remove the
// row. Anything else is a plain failure, never a declared one: a crash, a missing manifest entry, a
// side that wasn't measured, a machine no tile held whole, a declared offender that stopped failing
// while the cell still fails, an offender the row doesn't name, or a named offender that fails for
// a kind the row doesn't name. The kinds are what keep a row from hiding a worse defect on the same
// keys: a row declared for a one-pixel grey fringe (`fringe`) still fails when a side's core comes
// off the table width (`width`), and a row declared for the band-to-rail blends a page composites
// on the lane row beside a rail (`blend`) still fails when the band stops drawing and the board
// shows through (`colour` and `seam`). `runGradeCell` reaches the expected-failure mark (the spec's `test.fail()`)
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
  /** The kinds of failure the row explains. An offender failing for any other kind fails the cell. */
  kinds: readonly Exclude<FailKind, 'unmeasured'>[];
  /** Why the cell fails, with the widths the measured run read. */
  why: string;
}

/**
 * The rows, measured by `npm run e2e:capture` at the revisions that added them. Outline sides (plan
 * 107-06): 16 of the 18 cells fail; ratio 1 and ratio 2 at zoom 1 with antialiasing off pass.
 * Glyph legs, fault rings, belt dash, rails and caps (plan 107-07): 14 of 18 glyph cells, 10 of 42
 * fault-ring cells, 2 of 48 belt-dash cells, 2 of 42 rail cells and 6 of 48 cap cells fail. Since
 * review 107 CR-01 the grey-fringe half of STRK-01 is graded with antialiasing off too, and
 * the rule follows the live WebGL context's `antialias`: at ratio 1.1818 the boot and full-screen
 * boot cells with antialiasing off read a 1 px fringe on unantialiased strokes, so 15 of 18 glyph cells now
 * fail (the boot-zoom glyph cell at 1.1818 with antialiasing off is new) and two outline rows and one more glyph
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
 * boot and full-screen boot, antialiasing off and on, where every leg reads the table's
 * width and only a Chromium-only fringe fails.
 *
 * Since the fault ring draws at least 1.5 device px wide on a centre snapped to a whole device pixel,
 * no fault ring has a gap and every one is at least one device pixel wide with antialiasing on, so
 * the rows at zoom 0.75 and 1 with antialiasing on and the ratio-2 row are gone. Five stay: three at
 * zoom 0.5 where the hole closes on the rays at 45 degrees (the nub's radii, not the stroke; one of
 * them, ratio 1 with antialiasing off, passed before only because its ring drew 0.625 device px wide, under
 * the floor), and two at ratio 1.1818 with antialiasing off where one ring reads pixels only the page's
 * compositing blends. 21 rows in all.
 *
 * Since a belt's lane is filled with `ramp[1]`, every belt-band cell at ratios 1 and 2 passes, and
 * ratio 1.1818 with antialiasing off at zoom 1. The other 15 ratio-1.1818 cells are declared: each failing tile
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
 *
 * Since the hover ring, the selection outline and the alert ring draw as four filled rects on whole
 * device pixels at the table's width (the hover ring just outside the chassis, touching it), and the
 * rotate ring takes the 1.5 device px curved-stroke floor on a snapped centre, every ring cell at
 * ratios 1 and 2 passes and 23 ring rows are gone. Seven stay, all at ratio 1.1818: six where the
 * selection's bottom side reads a 1 px grey fringe at zoom 1, boot and full-screen boot, antialiasing
 * off and on, and the alert ring at zoom 0.5 with antialiasing on, where its one-pixel line
 * reads just under one pixel. With antialiasing off the renderer can't draw those blends, so they come
 * from the page's compositing at this ratio, like the 1.1818 outline, glyph, fault-ring and belt-band
 * rows above. 34 rows in all.
 *
 * Every ratio-1.1818 row was then read on the real WebKitGTK app, a self-contained build run on a
 * private X display sized 1891 by 1182 device px with GDK_DPI_SCALE 1.1818, through
 * `scripts/measure-real-app.ts`. With antialiasing off, as the app then shipped, each of those cells passes there: no
 * fringe, no blended band pixel, and every core at the size table's width. Each row's `why` ends with
 * that reading. That build had antialiasing off and no way to turn it on, so the rows with
 * antialiasing on carry its reading of the same cell with antialiasing off.
 * The three fault-ring rows that fail on the hole alone are the nub radii, not the stroke: the real
 * app shows the same hole at ratio 1 and zoom 0.5, and they stay open until the nub radii change.
 *
 * Review 108 gave each row the kinds of failure it explains (CR-01) and graded the hover ring and
 * the selection outline at every rings zoom (CR-02). One cell that the old grader skipped fails:
 * ratio 1.1818, antialiasing on, zoom 0.5, where the selection's right side reads just under one
 * pixel, like the alert ring in the same cell, and is declared. Putting a turned machine's chassis
 * back on its own root (CR-03) moved machine 5, the one turned machine with a fault port: its
 * fault ring now passes the ratio-1.1818 cell with antialiasing off at zoom 0.5, whose row is gone,
 * and joins the other six in the hole row with antialiasing on. 34 rows in all.
 *
 * Until here the build shipped with antialiasing off: the boot then named `shipped` drew without
 * it, and a dev-only flag booted the other with it on. Now the build ships antialiased, so the
 * `shipped` boot draws with antialiasing on and the `off` boot uses a dev-only flag to draw the old
 * look. Every row moved with its meaning: the 16 rows read with antialiasing off are `off` rows, and
 * the 18 read with it on are `shipped` rows. A measured run with the rows moved passed with every
 * one of them failing on exactly its offenders, so no offender, kind or width changed; the rename
 * changes no pixel. The real app was read only before antialiasing shipped, so each `shipped` row
 * still carries that reading with antialiasing off, and its antialiased reading is still to come.
 * 34 rows in all.
 */
export const DECLARED_DEFECTS: readonly DeclaredDefect[] = [
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 'boot',
    fixes: 'STRK-01',
    kinds: ['fringe'],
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
    why: 'ratio 1.1818, antialiasing off, boot zoom (scale 1.3028): every machine reads the same core on all four sides, 5 device px, the width the size table gives at this quantum. 16 sides on 10 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 3 right, machine 3 left, machine 4 bottom, machine 5 bottom, machine 6 bottom, machine 9 right, machine 9 left, machine 10 top, machine 10 right, machine 10 bottom, machine 10 left, machine 29 bottom, machine 30 top, machine 30 bottom. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every machine read the same 5 device px core on all four sides with no fringe (52 sides, at the boot scale the app picks, 1.2978, and again at 1.3028).',
  },
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    kinds: ['fringe'],
    offenders: [
      '1:bottom',
      '2:bottom',
      '5:bottom',
      '9:right', '9:left',
      '10:top', '10:right', '10:bottom', '10:left',
      '29:top', '29:bottom',
      '30:top', '30:bottom',
    ],
    why: 'ratio 1.1818, antialiasing off, full-screen boot zoom (scale 2.8853): every machine reads the same core on all four sides, 10 device px, the width the size table gives at this quantum. 13 sides on 7 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 5 bottom, machine 9 right, machine 9 left, machine 10 top, machine 10 right, machine 10 bottom, machine 10 left, machine 29 top, machine 29 bottom, machine 30 top, machine 30 bottom. Machines 3 and 7 read no fringe since the tile that measures them is clear of the status strip. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every machine read the same 10 device px core on all four sides with no fringe (168 sides).',
  },
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-01',
    kinds: ['fringe'],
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
    why: 'ratio 1.1818, antialiasing on, boot zoom (scale 1.3028): every machine reads the same core on all four sides, 5 device px, the width the size table gives at this quantum. 11 sides on 10 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 3 right, machine 4 bottom, machine 5 bottom, machine 6 bottom, machine 9 right, machine 10 right, machine 10 bottom, machine 29 bottom, machine 30 bottom. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every machine read the same 5 device px core on all four sides with no fringe (52 sides, at the boot scale the app picks, 1.2978, and again at 1.3028) at this zoom.',
  },
  {
    property: 'outline-sides',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    kinds: ['fringe'],
    offenders: [
      '1:bottom',
      '2:bottom',
      '5:bottom',
      '9:right',
      '10:right', '10:bottom',
      '29:bottom',
      '30:bottom',
    ],
    why: 'ratio 1.1818, antialiasing on, full-screen boot zoom (scale 2.8853): every machine reads the same core on all four sides, 10 device px, the width the size table gives at this quantum. 8 sides on 7 machines carry a 1 px grey fringe: machine 1 bottom, machine 2 bottom, machine 5 bottom, machine 9 right, machine 10 right, machine 10 bottom, machine 29 bottom, machine 30 bottom. Machines 3 and 7 read no fringe since the tile that measures them is clear of the status strip. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every machine read the same 10 device px core on all four sides with no fringe (168 sides) at this zoom.',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 'boot',
    fixes: 'STRK-01',
    kinds: ['fringe'],
    offenders: [
      '1:leg-6', '1:leg-13',
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing off, boot zoom (scale 1.3028): every leg of both Factory glyphs reads the same core, 3 device px, the width the size table gives a 2u stroke at this quantum. 10 legs carry a 1 px grey fringe: machine 1 legs 6 and 13; machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every leg of both Factory glyphs read the same 3 device px core with no fringe (28 legs, at the boot scale the app picks, 1.2978, and at 1.3028).',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    kinds: ['fringe'],
    offenders: [
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing off, full-screen boot zoom (scale 2.8853): every leg of both Factory glyphs reads the same core, 7 device px, the width the size table gives a 2u stroke at this quantum. 8 legs carry a 1 px grey fringe: machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every leg of both Factory glyphs read the same 7 device px core with no fringe (98 legs).',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-01',
    kinds: ['fringe'],
    offenders: [
      '1:leg-6', '1:leg-13',
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing on, boot zoom (scale 1.3028): every leg of both Factory glyphs reads the same core, 3 device px, the width the size table gives a 2u stroke at this quantum. 10 legs carry a 1 px grey fringe: machine 1 legs 6 and 13; machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every leg of both Factory glyphs read the same 3 device px core with no fringe (28 legs, at the boot scale the app picks, 1.2978, and at 1.3028) at this zoom.',
  },
  {
    property: 'glyph-strokes',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-01',
    kinds: ['fringe'],
    offenders: [
      '30:leg-0', '30:leg-2', '30:leg-4', '30:leg-6', '30:leg-7', '30:leg-9', '30:leg-11', '30:leg-13',
    ],
    why: 'ratio 1.1818, antialiasing on, full-screen boot zoom (scale 2.8853): every leg of both Factory glyphs reads the same core, 7 device px, the width the size table gives a 2u stroke at this quantum. 8 legs carry a 1 px grey fringe: machine 30 legs 0, 2, 4, 6, 7, 9, 11 and 13. The fringe shows in Chromium only at this ratio, where the 1891 px backing store is shown as a 1600.11 CSS px canvas the page composites, and with antialiasing off no edge the renderer draws can make a grey pixel. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), every leg of both Factory glyphs read the same 7 device px core with no fringe (98 legs) at this zoom.',
  },
  {
    property: 'fault-ring',
    dpr: 1,
    aa: 'off',
    zoom: 0.5,
    fixes: 'STRK-02',
    kinds: ['hole'],
    offenders: [
      '3:fault-1', '4:fault-1', '5:fault-1', '7:fault-4', '9:fault-1', '10:fault-1', '30:fault-2',
    ],
    why: 'ratio 1, antialiasing off, zoom 0.5: 7 bare fault rings keep the hole on every ray but the two at 45 degrees (the hole is filled on 2 of 17 rays, 2 of 14 on machine 30), with no gap and a radial core of 1 device px on every ray. The ring is drawn 1.5 device px wide, the curved-stroke floor, around radius 2.5 device px, with a core 1 device px in radius, both centred on a pixel corner. On the rays at 45 degrees the next pixel past the core is already inside the ring, so no floor pixel shows between them there. That is the nub radii at this zoom, not the stroke width: any ring of at least one device pixel closes the hole on those rays, and the nub sizes are unchanged this phase. The real WebKitGTK app with antialiasing off at ratio 1 shows the same: all 7 rings keep a 1 device px core with no gap and fill the hole on 2 of 17 rays (2 of 14 on machine 30). It stays open until the nub radii change, which the nub-size work after antialiasing takes on.',
  },
  {
    property: 'fault-ring',
    dpr: 1,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    kinds: ['hole'],
    offenders: [
      '3:fault-1', '4:fault-1', '5:fault-1', '7:fault-4', '9:fault-1', '10:fault-1', '30:fault-2',
    ],
    why: 'ratio 1, antialiasing on, zoom 0.5: 7 bare fault rings fail on the hole alone, with no gap and an effective width of 1.502 device px on every ray: the hole is filled on 10 of 17 rays (8 of 14 on machine 30), where the antialiased ring and core blend over the one-pixel hole. The ring is drawn 1.5 device px wide, the curved-stroke floor, around radius 2.5 device px, with a core 1 device px in radius, both centred on a pixel corner. On the rays at 45 degrees the next pixel past the core is already inside the ring, so no floor pixel shows between them there. That is the nub radii at this zoom, not the stroke width: any ring of at least one device pixel closes the hole on those rays, and the nub sizes are unchanged this phase. The real WebKitGTK app, read only before antialiasing shipped, at ratio 1 and zoom 0.5 with antialiasing off shows the same hole filled on 2 of 17 rays (2 of 14 on machine 30) on all 7 rings. It stays open until the nub radii change, which the nub-size work after antialiasing takes on.',
  },
  {
    property: 'fault-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 0.75,
    fixes: 'STRK-02',
    kinds: ['floor'],
    offenders: [
      '30:fault-2',
    ],
    why: 'ratio 1.1818, antialiasing off, zoom 0.75: machine 30 port 2 reads a radial core of 0 device px on some ray in the first tile, with no gap, the hole kept and an effective width of 1.034 device px; every other ring reads a core of 1. The ring reads pixels blended between the ring ink and the floor although the WebGL context is unantialiased, which only the page compositing the 1600.11 CSS px canvas at this ratio can produce; every ring at ratios 1 and 2 reads a core of at least 1 at the same zoom. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 10 rings at zoom 0.75 read a core of at least 1 device px on every ray, with no gap and the hole kept, machine 30 included.',
  },
  {
    property: 'fault-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    kinds: ['hole'],
    offenders: [
      '3:fault-1', '4:fault-1', '5:fault-1', '7:fault-4', '9:fault-1', '10:fault-1', '30:fault-2',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.5: all 7 bare fault rings fail on the hole alone, filled on 2 of 17 rays each (the rays at 45 degrees; 1 of 17 on machine 5), with no gap. Machine 5 is the one turned machine with a fault port; it passed here, and failed the cell with antialiasing off, until review 108 CR-03 put a turned chassis back on its own root, and it now reads like the other six. The ring is drawn 1.5 device px wide, the curved-stroke floor, around radius 2.5 device px, with a core 1 device px in radius, both centred on a pixel corner. On the rays at 45 degrees the next pixel past the core is already inside the ring, so no floor pixel shows between them there. That is the nub radii at this zoom, not the stroke width: any ring of at least one device pixel closes the hole on those rays, and the nub sizes are unchanged this phase. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818) keeps the hole on every ray of all 7 rings at this zoom, each with a core of at least 1 device px and no gap. The closing on the rays at 45 degrees is the nub radii, so the row stays open until the nub radii change, which the nub-size work after antialiasing takes on.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 0.25,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing off, zoom 0.25: 31 of 31 straight tiles read 2 to 16 lane px (of 6 to 24 read per tile) off the band colour 0x2a2f3a, most often 0x373d48, 0x373c48, 0x383d49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 0.25, 396 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 0.5,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing off, zoom 0.5: 31 of 31 straight tiles read 10 to 32 lane px (of 62 to 176 read per tile) off the band colour 0x2a2f3a, most often 0x3a3f4b, 0x393e4a, 0x343945, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 0.5, 3360 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 0.75,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '27:band-0',
      '28:band-1',
    ],
    why: 'ratio 1.1818, antialiasing off, zoom 0.75: 25 of 31 straight tiles read 23 to 50 lane px (of 190 to 420 read per tile) off the band colour 0x2a2f3a, most often 0x3d434f, 0x3c414d, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 0.75, 15288 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 2,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '20:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing off, zoom 2: 6 of 31 straight tiles read 75 to 76 lane px (of 1924 to 2888 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x333844, 0x363b47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 2, 133974 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 4,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-4', '21:band-0', '21:band-1',
      '21:band-2', '22:band-0', '22:band-1', '22:band-2', '24:band-0', '24:band-1', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing off, zoom 4: 20 of 31 straight tiles read 151 to 248 lane px (of 7228 to 11248 read per tile) off the band colour 0x2a2f3a, most often 0x393e4a, 0x333843, 0x323843, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 4, 653833 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 'boot',
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '23:band-0', '23:band-1', '24:band-0', '24:band-1', '25:band-2', '25:band-3',
      '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3', '26:band-4', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing off, boot zoom: 28 of 31 straight tiles read 57 to 82 lane px (of 632 to 1100 read per tile) off the band colour 0x2a2f3a, most often 0x373c48, 0x343945, 0x383e49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at boot zoom, 25202 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '21:band-0', '21:band-1', '21:band-2',
      '22:band-2', '25:band-2', '25:band-3', '25:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1',
      '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing off, full-screen boot zoom: 18 of 31 straight tiles read 1 to 110 lane px (of 4028 to 5940 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x353b46, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at full-screen boot zoom, 514884 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.25,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.25: 31 of 31 straight tiles read 2 to 16 lane px (of 6 to 24 read per tile) off the band colour 0x2a2f3a, most often 0x373d48, 0x373c48, 0x383d49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 0.25, 396 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3',
      '26:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.5: 31 of 31 straight tiles read 9 to 31 lane px (of 62 to 176 read per tile) off the band colour 0x2a2f3a, most often 0x3a3f4b, 0x393e4a, 0x3a404c, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 0.5, 3360 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.75,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '22:band-0', '22:band-1', '22:band-2', '23:band-0', '23:band-1', '24:band-0',
      '24:band-1', '25:band-2', '25:band-3', '25:band-4', '26:band-0', '26:band-1', '26:band-2', '27:band-0',
      '28:band-1',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 0.75: 25 of 31 straight tiles read 23 to 50 lane px (of 190 to 420 read per tile) off the band colour 0x2a2f3a, most often 0x3d434f, 0x3c414d, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 0.75, 15288 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 2,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '20:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 2: 6 of 31 straight tiles read 76 lane px (of 1924 to 2888 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x333844, 0x363b47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 2, 133974 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 4,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-4', '21:band-0', '21:band-1',
      '21:band-2', '22:band-0', '22:band-1', '22:band-2', '24:band-0', '24:band-1', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, zoom 4: 20 of 31 straight tiles read 151 to 246 lane px (of 7228 to 11248 read per tile) off the band colour 0x2a2f3a, most often 0x393e4a, 0x323843, 0x333843, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at zoom 4, 653833 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '20:band-2', '20:band-4', '21:band-0',
      '21:band-1', '21:band-2', '23:band-0', '23:band-1', '24:band-0', '24:band-1', '25:band-2', '25:band-3',
      '25:band-4', '26:band-0', '26:band-1', '26:band-2', '26:band-3', '26:band-4', '27:band-0', '27:band-1',
      '27:band-2', '28:band-1', '28:band-3', '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, boot zoom: 28 of 31 straight tiles read 49 to 77 lane px (of 632 to 1100 read per tile) off the band colour 0x2a2f3a, most often 0x373c48, 0x343945, 0x383e49, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at boot zoom, 25202 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'belt-band',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-04',
    kinds: ['blend'],
    offenders: [
      '18:band-0', '18:band-1', '19:band-0', '19:band-1', '20:band-0', '21:band-0', '21:band-1', '21:band-2',
      '25:band-2', '25:band-3', '25:band-4', '27:band-0', '27:band-1', '27:band-2', '28:band-1', '28:band-3',
      '28:band-4',
    ],
    why: 'ratio 1.1818, antialiasing on, full-screen boot zoom: 17 of 31 straight tiles read 109 to 176 lane px (of 4028 to 5940 read per tile) off the band colour 0x2a2f3a, most often 0x343945, 0x353b46, 0x363c47, all between the band and the rail ink 0xb0bacb, on the lane row beside a rail. No tile shows a board-coloured column and none went unmeasured, and the same tiles at ratios 1 and 2 read only the band. The band and rails are filled rects on whole device pixels, so these blends come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), all 31 straight tiles read only the band colour at full-screen boot zoom, 514884 lane px with none off it and no board-coloured column.',
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 'boot',
    fixes: 'STRK-02',
    kinds: ['fringe'],
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing off, boot zoom (quantum 1.540), widths in device px. Machine 5's selection outline, bottom: a 1 px grey fringe below the band (fringe right 0, bottom 1); the hover ring, the selection's right side and the rotate ring pass. The selection outline is four filled rects on whole device pixels at the table width, and with antialiasing off the renderer can't draw a blended pixel, yet at this ratio every edge of it, and of the chassis beside it, reads blends of its ink with its neighbours. Those come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the renderer is not bent to suit it. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 3 device px core with no fringe on its right and bottom sides at boot zoom, the table's width.",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: 1,
    fixes: 'STRK-02',
    kinds: ['fringe'],
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing off, zoom 1 (quantum 1.182), widths in device px. Machine 5's selection outline, bottom: a 1 px grey fringe below the band (fringe right 0, bottom 1); the hover ring, the selection's right side and the rotate ring pass. The selection outline is four filled rects on whole device pixels at the table width, and with antialiasing off the renderer can't draw a blended pixel, yet at this ratio every edge of it, and of the chassis beside it, reads blends of its ink with its neighbours. Those come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the renderer is not bent to suit it. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 2 device px core with no fringe on its right and bottom sides at zoom 1, the table's width.",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'off',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    kinds: ['fringe'],
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing off, full-screen boot zoom (quantum 3.410), widths in device px. Machine 5's selection outline, bottom: a 1 px grey fringe below the band (fringe right 0, bottom 1); the hover ring, the selection's right side and the rotate ring pass. The selection outline is four filled rects on whole device pixels at the table width, and with antialiasing off the renderer can't draw a blended pixel, yet at this ratio every edge of it, and of the chassis beside it, reads blends of its ink with its neighbours. Those come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the renderer is not bent to suit it. On the real WebKitGTK app with antialiasing off at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 7 device px core with no fringe on its right and bottom sides at full-screen boot zoom, the table's width.",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 'boot',
    fixes: 'STRK-02',
    kinds: ['fringe'],
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing on, boot zoom (quantum 1.540), widths in device px. Machine 5's selection outline, bottom: a 1 px grey fringe below the band (fringe right 0, bottom 1); the hover ring, the selection's right side and the rotate ring pass. The selection outline is four filled rects on whole device pixels at the table width, and with antialiasing off the renderer can't draw a blended pixel, yet at this ratio every edge of it, and of the chassis beside it, reads blends of its ink with its neighbours. Those come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the renderer is not bent to suit it. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 3 device px core with no fringe on its right and bottom sides at boot zoom, the table's width.",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 1,
    fixes: 'STRK-02',
    kinds: ['fringe'],
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing on, zoom 1 (quantum 1.182), widths in device px. Machine 5's selection outline, bottom: a 1 px grey fringe below the band (fringe right 0, bottom 1); the hover ring, the selection's right side and the rotate ring pass. The selection outline is four filled rects on whole device pixels at the table width, and with antialiasing off the renderer can't draw a blended pixel, yet at this ratio every edge of it, and of the chassis beside it, reads blends of its ink with its neighbours. Those come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the renderer is not bent to suit it. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 2 device px core with no fringe on its right and bottom sides at zoom 1, the table's width.",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: FULLSCREEN_BOOT_ZOOM,
    fixes: 'STRK-02',
    kinds: ['fringe'],
    offenders: ['selection:5:bottom'],
    why: "Ratio 1.1818, antialiasing on, full-screen boot zoom (quantum 3.410), widths in device px. Machine 5's selection outline, bottom: a 1 px grey fringe below the band (fringe right 0, bottom 1); the hover ring, the selection's right side and the rotate ring pass. The selection outline is four filled rects on whole device pixels at the table width, and with antialiasing off the renderer can't draw a blended pixel, yet at this ratio every edge of it, and of the chassis beside it, reads blends of its ink with its neighbours. Those come from how Chromium composites the 1600.11 CSS px canvas at this ratio, as for the declared 1.1818 outline and glyph rows; the renderer is not bent to suit it. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 7 device px core with no fringe on its right and bottom sides at full-screen boot zoom, the table's width.",
  },
  {
    property: 'alert-ring',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    kinds: ['floor'],
    offenders: ['1:alert-top', '1:alert-right', '1:alert-bottom', '1:alert-left'],
    why: "Ratio 1.1818, antialiasing on, zoom 0.5 (quantum 0.591), widths in device px. Machine 1's alert ring is W(2u, q) = 1 device px of four filled rects on whole device pixels, continuous on every side, and the same ring with antialiasing off passes. Read through the pinned blink alpha it measures top 0.908, right 0.942, bottom 0.897 and left 0.944 effective on some line, under 1: the page's compositing at this ratio spreads the one-pixel line over two rows, as for the declared 1.1818 outline and glyph rows. The renderer is not bent to suit it. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 1's alert ring read a 1 device px core on all four sides at zoom 0.5, effective 0.995 through the blink alpha.",
  },
  {
    property: 'overlay-rings',
    dpr: FRACTIONAL_DPR,
    aa: 'shipped',
    zoom: 0.5,
    fixes: 'STRK-02',
    kinds: ['floor'],
    offenders: ['selection:5:right'],
    why: "Ratio 1.1818, antialiasing on, zoom 0.5 (quantum 0.591), widths in device px. Machine 5's selection outline is W(2, q) = 1 device px of four filled rects on whole device pixels, and its right side reads 0.945 effective on some line, under 1, with no gap; the bottom side, the hover ring and the rotate ring pass, and the same cell with antialiasing off passes. Like the alert ring's row for this cell, the page's compositing at this ratio spreads the one-pixel line over two columns. This cell went ungraded until review 108 CR-02, when the hover ring and the selection outline were first graded below zoom 1. The real app was read only before antialiasing shipped, so its antialiased reading of this cell is still to come. With antialiasing off, on the real WebKitGTK app at this ratio (an 1891 by 1182 device px window, GDK_DPI_SCALE 1.1818), machine 5's selection outline read a 1 device px core and effective width on its right and bottom sides at zoom 0.5.",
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
 * measured, each row key the result doesn't hold, each result key the row doesn't name, and each
 * kind an offender fails for that the row doesn't name. An empty list means the cell fails on
 * exactly its declared offenders, all of them measured, each for a declared kind.
 */
export function checkDeclared(row: DeclaredDefect, result: Grade): string[] {
  const reasons: string[] = [];
  const keys = new Set(result.offenders.map((o) => o.key));
  const declared = new Set(row.offenders);
  const kinds = new Set<FailKind>(row.kinds);
  for (const o of result.offenders) if (o.unmeasured) reasons.push(`${o.key} was not measured, so this cell can't be judged against its row: ${o.text}`);
  for (const k of row.offenders) if (!keys.has(k)) reasons.push(`${k} is declared but no longer fails`);
  for (const o of result.offenders) if (!declared.has(o.key)) reasons.push(`${o.key} fails but the row doesn't declare it: ${o.text}`);
  for (const o of result.offenders) {
    const other = o.kinds.filter((k) => k !== 'unmeasured' && !kinds.has(k));
    if (other.length > 0) reasons.push(`${o.key} fails as ${other.join(', ')}, and the row declares only ${row.kinds.join(', ')}: ${o.text}`);
  }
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
