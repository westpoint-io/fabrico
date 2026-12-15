import { fileURLToPath } from 'node:url';
import { CELL } from '../../shared/geometry';
// The machine and tread detail cuts, imported from the size table, which imports nothing from
// Pixi, so the Playwright runner can load it.
import { LOD_MIN_MACHINE_PX, LOD_MIN_TREAD_PX } from '../../src/render/sizeTable';
import type { SceneMachine, TileMeasurements } from './boardMeasure';

// captureMatrix.ts - what the board capture set boots, which zooms it captures at, and which
// cells each graded property expects a subject in.
//
// A BOOT is one browser context: one pixel ratio and one antialiasing setting. The capture test
// boots each one once and wheels through every zoom on that one page, so the host boots the demo
// board once per boot rather than once per zoom. A CELL is a boot at one zoom. The grading
// project generates one test per (property, cell) from `gradingCells`, at collection time, and
// reads what the capture project measured from that boot's manifest.

/**
 * `shipped` is the build's own antialiasing setting, which is on; `off` boots with the dev-only
 * flag that turns antialiasing off, so the capture set can still photograph the old look.
 */
export type AaSetting = 'shipped' | 'off';

/** `boot` is whatever zoom the board's own fit lands on; a number is an exact camera scale. */
export type CaptureZoom = 'boot' | number;

export interface CaptureBoot {
  dpr: number;
  aa: AaSetting;
}

export interface CaptureCell extends CaptureBoot {
  zoom: CaptureZoom;
}

/**
 * The properties the grading project checks. Each one names what it measures on screen:
 *
 * - `outline-sides`: the four sides of a machine outline read the same width (STRK-01).
 * - `glyph-strokes`: the legs of the Factory glyph read the same width (STRK-01).
 * - `fault-ring`: each bare fault port ring is continuous, keeps its hole and is at least one
 *   device pixel wide (STRK-02).
 * - `belt-dash`: each straight belt tile's dash, or its low-zoom tick, has no gap (STRK-02).
 * - `rail-vs-outline`: a belt rail is no wider than a machine outline in the same capture (STRK-03).
 * - `cap-in-cell`: a belt end cap is no wider than one cell (STRK-03).
 * - `belt-band`: the lane between a straight belt tile's rails reads the band colour, one ramp step
 *   off the board, and no column along a run reads the board colour (STRK-04).
 * - `dot-in-cell`: an item dot is no wider than its cell, nor than the size table's marker bound,
 *   `ceil(MARKER_MAX_ACROSS x q) + 1` device px (STRK-03).
 * - `overlay-rings`: the hover ring and the selection outline read four equal sides at the table
 *   width with no fringe at zoom 1 and the boot zooms, and the rotate handle's ring is continuous
 *   and at least one device pixel wide on every ray at every rings zoom (STRK-02).
 * - `alert-ring`: a faulted machine's alert ring reads four equal sides at the table width at zoom 1
 *   and the boot zooms, and is continuous and at least one device pixel wide at every rings zoom
 *   (STRK-02).
 */
export type PropertyId =
  | 'outline-sides'
  | 'glyph-strokes'
  | 'fault-ring'
  | 'belt-dash'
  | 'rail-vs-outline'
  | 'cap-in-cell'
  | 'belt-band'
  | 'dot-in-cell'
  | 'overlay-rings'
  | 'alert-ring';

/** Every property, in the order the grading project generates its tests. */
export const PROPERTY_IDS: readonly PropertyId[] = [
  'outline-sides',
  'glyph-strokes',
  'fault-ring',
  'belt-dash',
  'rail-vs-outline',
  'cap-in-cell',
  'belt-band',
  'dot-in-cell',
  'overlay-rings',
  'alert-ring',
];

/**
 * The zooms the size table's marker bound is graded at: below zoom 1, where markers grow to keep
 * their size on screen and the 0.35-cell cap is what stops them.
 */
export const MARKER_BOUND_ZOOMS: readonly number[] = [0.25, 0.5, 0.75];

/**
 * Which of a boot's three capture passes a property is graded from.
 *
 * - `board`: the board after the toolbar's Pause. Pause drains the board before it holds, so no
 *   item is in flight and nothing on a belt is masked by a dot. Every property but `dot-in-cell`.
 * - `items`: the board held by one Step taken while it plays, so the items in flight stay on their
 *   belts. Captured at `MARKER_BOUND_ZOOMS` only, and graded for `dot-in-cell` only.
 * - `rings`: the board held on a tick where a machine reads FAULTED, with one machine selected
 *   through a click and the real pointer resting on another, so the hover ring, the selection
 *   outline, the rotate handle and the alert ring are all on screen. Captured at `RINGS_ZOOMS`,
 *   and graded for `overlay-rings` and `alert-ring` only.
 */
export type CapturePass = 'board' | 'items' | 'rings';

/** The pass a property's cells are graded from. */
export function capturePassFor(property: PropertyId): CapturePass {
  if (property === 'dot-in-cell') return 'items';
  if (property === 'overlay-rings' || property === 'alert-ring') return 'rings';
  return 'board';
}

/**
 * The fractional pixel ratio the capture set boots at besides 1 and 2: the `devicePixelRatio` read
 * from the shipped app in a full-screen 3840x2160 window on the maintainer's screen,
 * 1.181793212890625. On an Xvfb display, `GDK_DPI_SCALE=1.1818` reproduces this ratio in the real
 * app (WebKitGTK), which is how the real-app walk boots at it.
 */
export const FRACTIONAL_DPR = 1.181793212890625;

/**
 * The zoom the shipped app's own fit lands on in that same full-screen 3840x2160 window at
 * `FRACTIONAL_DPR`: 2.8853387774251424. The 1600x1000 viewport here fits at a much smaller zoom,
 * so this is captured as an exact zoom of its own. It is the zoom the board opens at on that
 * screen, so the outline rule treats it like `boot`.
 */
export const FULLSCREEN_BOOT_ZOOM = 2.8853387774251424;

/** Two zooms this close are one capture: the later one is left out of `CAPTURE_ZOOMS`. */
export const ZOOM_DEDUP = 0.01;

/** The pixel ratios, without repeats, in ascending order. */
const CAPTURE_DPRS: readonly number[] = [...new Set([1, FRACTIONAL_DPR, 2])].sort((a, b) => a - b);

/** One boot per pixel ratio and antialiasing setting: ordered by ratio, `shipped` before `off`. */
export const CAPTURE_BOOTS: readonly CaptureBoot[] = CAPTURE_DPRS.flatMap((dpr) => [
  { dpr, aa: 'shipped' as const },
  { dpr, aa: 'off' as const },
]);

/**
 * Every zoom each boot captures, in this order. The full-screen boot zoom is left out when it lands
 * within `ZOOM_DEDUP` of a zoom already listed (at 2.885 it doesn't: the nearest is 2).
 */
export const CAPTURE_ZOOMS: readonly CaptureZoom[] = (() => {
  const zooms: CaptureZoom[] = ['boot', 0.25, 0.5, 0.75, 1, 2, 4];
  const near = zooms.some((z) => typeof z === 'number' && Math.abs(z - FULLSCREEN_BOOT_ZOOM) < ZOOM_DEDUP);
  return near ? zooms : [...zooms, FULLSCREEN_BOOT_ZOOM];
})();

/**
 * The zooms the rings pass captures at: every zoom from 0.5 to 4 where machines draw as vectors,
 * the two boot zooms included, in this order. 0.25 is left out: machines draw as kind blocks there,
 * with no alert ring.
 */
export const RINGS_ZOOMS: readonly CaptureZoom[] = [0.5, 0.75, 1, 'boot', 2, FULLSCREEN_BOOT_ZOOM, 4];

/** True for a zoom the board opens at: the 1600x1000 fit (`boot`) and the full-screen fit. */
export function isBootZoom(zoom: CaptureZoom): boolean {
  return zoom === 'boot' || zoom === FULLSCREEN_BOOT_ZOOM;
}

// ---------------------------------------------------------------------------
// Time limits (review 107 WR-05)
// ---------------------------------------------------------------------------
//
// A capture test's limit grows with its own work: the config's 90 s, every wait's budget, and the
// boot and per-tile shares `board.capture.ts` adds. Those budgets are sized for a runner several
// times slower than any seen, so a boot's limit reached about 27 minutes, six times a normal boot,
// and the six boots' limits summed to about 160 minutes against what was then a 65-minute
// `globalTimeout`. A browser wedged late in a boot burned that slack, and a wedge in boot 3 or later hit the global
// limit first, which ends the run with a top-level error that names no test. So each test is also
// held under a CEILING of its own: the slowest wall time measured for that boot, doubled (the walk's
// rule), and the ceilings plus the share kept for the rest of the run fit inside `globalTimeout`
// (`captureLimitProblems`, checked when the capture file loads and in `boardMeasure.test.ts`).

/**
 * The capture config's `globalTimeout`: the ceiling on one whole run. It is the six ceilings below
 * (113.4 min) plus `CAPTURE_OTHER_SHARE_MS` (2 min), 115.4 min, rounded up to the next five minutes.
 * The config keeps its own literal; `boardMeasure.test.ts` checks the two agree.
 */
export const CAPTURE_GLOBAL_TIMEOUT_MS = 120 * 60_000;

/**
 * The share of `CAPTURE_GLOBAL_TIMEOUT_MS` kept for everything that isn't a capture test: the
 * grading tests and Playwright's own start and the servers it waits for. When there were 216
 * grading tests they took 7.5 s on CI run 44867588480 and about 14 s on the slower runner of run
 * 45022991094; the 372 there are now read only manifests and took 0.2 s of test time in a local
 * run, about 26 s with the runner's start. Rounded up to 2 minutes.
 */
export const CAPTURE_OTHER_SHARE_MS = 2 * 60_000;

/**
 * The most one stretch of waits between two of the capture test's holds may add to its limit. The
 * largest single wait in a tile is the capture itself, `frameBudgetMs(CAPTURE_FRAMES)` = 11,943 ms
 * at the floor rate; rounded up to 12 s. The test holds its limit at `ceiling - this`, so a wait in
 * progress can lift it to the ceiling and no further, and it asserts at every hold that no stretch
 * of waits added more than this.
 */
export const CAPTURE_WAIT_OVERSHOOT_MS = 12_000;

/**
 * Each capture test's ceiling in ms, by boot id: the board and items passes' share plus the rings
 * pass's share, each the slowest wall time measured for it, doubled.
 *
 * Every time below was measured when the build shipped with antialiasing off, so the boot then
 * named `shipped` is today's `off` boot, and the boot then named `on` (antialiasing on through a
 * test flag) does the same work as today's `shipped` boot. Each ceiling stays with the work it was
 * measured for, so the slowest boot, ratio 2 with antialiasing on, keeps the longest ceiling.
 * The numbers are listed in the order antialiasing off, then on, per ratio.
 *
 * The board and items passes: the slowest runs on record are CI run 45022991094 on 1df4880 (a
 * runner 1.6 to 1.9 times slower than usual: 2.4, 2.9, 3.2 and 3.8 min for the ratio-1 and
 * ratio-1.1818 boots, 7.4 min for ratio 2 with antialiasing off, and 8.7 min for ratio 2 with
 * antialiasing on before its old limit stopped it, with its last zoom, about 138 s on that runner,
 * still to go, so about 11.0 min) and a local run on one core under a 75% CPU quota (8.0 min for
 * ratio 2 with antialiasing off, 10.0 with it on). The slowest of the two, doubled: 288, 348, 384,
 * 456, 960 and 1320 s.
 *
 * The rings pass (`CAPTURE_RINGS_DONE ... ringsMs=` in the log): a normal local run took 54.5, 60.5,
 * 53.7, 59.8, 66.2 and 69.6 s, and a local run on one core under a 75% CPU quota 95.9, 107.5, 107.0,
 * 137.9, 408.1 and 666.6 s, in the same order. The quota run is the slower for every boot; doubled
 * that adds 191.9, 215.1, 214.0, 275.8, 816.1 and 1333.1 s. Most of it is the Steps to a faulted tick,
 * whose count is chance (31 to 279 of `FAULT_STEP_BOUND`'s 400 across the runs measured) at up to
 * 1.6 s a Step under the quota, so a run that needs more Steps takes longer.
 *
 * The sums, rounded up to the next second: 8.0, 9.4, 10.0, 12.2, 29.6 and 44.2 minutes, 113.4 in
 * all. A normal local run of a whole boot, rings pass included, takes 1.6 to 2.8 minutes.
 */
export const CAPTURE_BOOT_CEILING_MS: Readonly<Record<string, number>> = {
  'dpr1-aa-shipped': 564_000,
  'dpr1-aa-off': 480_000,
  'dpr1.181793212890625-aa-shipped': 732_000,
  'dpr1.181793212890625-aa-off': 598_000,
  'dpr2-aa-shipped': 2_654_000,
  'dpr2-aa-off': 1_777_000,
};

/** The ceiling for one boot's capture test. Throws for a boot with none, so a new boot can't run unlimited. */
export function captureBootCeilingMs(boot: CaptureBoot, ceilings: Readonly<Record<string, number>> = CAPTURE_BOOT_CEILING_MS): number {
  const ms = ceilings[bootId(boot)];
  if (ms === undefined) throw new Error(`captureMatrix: boot ${bootId(boot)} has no entry in CAPTURE_BOOT_CEILING_MS`);
  return ms;
}

/**
 * What is wrong with the capture tests' ceilings, or an empty list: a boot with no ceiling, a
 * ceiling for no boot, a ceiling that leaves no room past the wait overshoot, and ceilings that,
 * with `otherMs` for the rest of the run, sum to more than `globalMs`. With any of these a wedged
 * boot could reach the global limit before its own, and the report would name no test.
 */
export function captureLimitProblems(
  ceilings: Readonly<Record<string, number>> = CAPTURE_BOOT_CEILING_MS,
  boots: readonly CaptureBoot[] = CAPTURE_BOOTS,
  globalMs: number = CAPTURE_GLOBAL_TIMEOUT_MS,
  otherMs: number = CAPTURE_OTHER_SHARE_MS,
): string[] {
  const problems: string[] = [];
  const ids = boots.map(bootId);
  for (const id of ids) if (ceilings[id] === undefined) problems.push(`boot ${id} has no ceiling`);
  for (const id of Object.keys(ceilings)) if (!ids.includes(id)) problems.push(`the ceiling for ${id} belongs to no boot`);
  for (const id of ids) {
    const ms = ceilings[id];
    if (ms !== undefined && ms <= CAPTURE_WAIT_OVERSHOOT_MS) problems.push(`boot ${id}'s ceiling of ${ms} ms leaves nothing past the ${CAPTURE_WAIT_OVERSHOOT_MS} ms wait overshoot`);
  }
  const sum = ids.reduce((acc, id) => acc + (ceilings[id] ?? 0), 0);
  if (sum + otherMs > globalMs) {
    problems.push(
      `the capture tests' ceilings sum to ${sum / 60_000} min, which with ${otherMs / 60_000} min for the rest of the run is over the ${globalMs / 60_000} min globalTimeout`,
    );
  }
  return problems;
}

/** A file-name-safe id for a boot, for example `dpr1-aa-shipped` or `dpr1.181793212890625-aa-off`. */
export function bootId(boot: CaptureBoot): string {
  return `dpr${boot.dpr}-aa-${boot.aa}`;
}

/**
 * A file-name-safe id for a zoom, also its token in test titles: `boot`, `fullscreen-boot` for
 * `FULLSCREEN_BOOT_ZOOM`, or the scale as written (`1`, `0.75`).
 */
export function zoomId(zoom: CaptureZoom): string {
  if (zoom === 'boot') return 'boot';
  if (zoom === FULLSCREEN_BOOT_ZOOM) return 'fullscreen-boot';
  return String(zoom);
}

/** The test title of one grading cell, for example `outline-sides dpr=1 aa=shipped zoom=1`. */
export function cellTitle(property: PropertyId, cell: CaptureCell): string {
  return `${property} dpr=${cell.dpr} aa=${cell.aa} zoom=${zoomId(cell.zoom)}`;
}

/** Where every boot's captures and manifest go: `frontend/test-results/capture/`. */
export const CAPTURE_ROOT = fileURLToPath(new URL('../../test-results/capture/', import.meta.url));

/** One boot's directory under `CAPTURE_ROOT`. */
export function captureDir(boot: CaptureBoot): string {
  return `${CAPTURE_ROOT}${bootId(boot)}`;
}

/** True when straight belt tiles draw the full dash at this camera scale (else the low-zoom tick). */
export function treadDrawnAsDash(scale: number): boolean {
  return scale * CELL >= LOD_MIN_TREAD_PX;
}

/**
 * True when machines draw as vectors (an outline and a glyph) at this zoom. A boot zoom is the
 * board's fit and is known only once captured, so it is taken as drawn here and its capture's
 * machines are what the grade then reads.
 */
export function machinesDrawnAsVectors(zoom: CaptureZoom): boolean {
  return zoom === 'boot' || zoom * CELL >= LOD_MIN_MACHINE_PX;
}

/**
 * One capture as the manifest records it: what was asked, what was read back, what was measured.
 * A zoom where the board overflows the viewport has one entry per tile, in tile order, all with the
 * same `cell`.
 */
export interface CaptureEntry {
  cell: CaptureCell;
  /** The pass the capture belongs to; a cell's tiles are the entries of its property's pass. */
  pass: CapturePass;
  /** The zoom's token in test titles and on the page (`zoomId`). */
  zoomId: string;
  /** The tile's place in its zoom's tile order, from 0. */
  tile: number;
  /**
   * The PNG, relative to `CAPTURE_ROOT`: `z-<zoom>-t<tile>.png`, `z-<zoom>-items-t<tile>.png` in the
   * items pass, `z-<zoom>-rings-t<tile>.png` in the rings pass.
   */
  png: string;
  /** The camera scale the board's own fit landed on at this boot, read before any wheel. */
  bootScale: number;
  /** The camera read back after the zoom settled, not the zoom that was asked for. */
  camera: { x: number; y: number; scale: number };
  dpr: number;
  backing: { width: number; height: number };
  client: { width: number; height: number };
  gl: { antialias: boolean | null; samples: number | null };
  tick: number;
  /**
   * Every machine in the scene (label nodes left out), in node-id order. A machine graded in this
   * tile is in `measurements`; one that isn't on the canvas and clear of chrome here isn't.
   */
  scene: SceneMachine[];
  /**
   * Per property, every subject the scene holds for it, whether or not this tile could read it:
   * machine ids (`outline-sides`), Factory glyph node ids, `<node>:fault-<port>`,
   * `<belt>:tile-<n>`, `<belt>:rail`, `<belt>:collar-<n>`, `dot-<index in itemDots>`, `hover:<id>`,
   * `selection:<id>`, `rotate:<id>`, `<id>:alert`. The grade takes the union over a cell's
   * tiles, so a subject no tile measured is an offender, and a cell with no subject at all fails.
   */
  subjects: Record<PropertyId, string[]>;
  /** Per property, the rows measured in this tile: only subjects whose whole sampling area is clear here. */
  measurements: TileMeasurements;
}

/** `<captureDir>/manifest.json`: every capture one boot took. */
export interface CaptureManifest {
  boot: CaptureBoot;
  entries: CaptureEntry[];
}

/**
 * True when a requirement promises the outline-sides property at this zoom. STRK-01 promises equal
 * sides with no grey fringe "at zoom 1 and at boot zoom", and no requirement promises them anywhere
 * else, so only those zooms are graded. The captures at the other zooms still carry their measured
 * widths for the per-run page.
 */
export function outlineSidesPromisedAt(zoom: CaptureZoom): boolean {
  return zoom === 1 || isBootZoom(zoom);
}

/**
 * The zooms where a requirement promises the property, and where its subject is drawn:
 *
 * - `outline-sides` and `glyph-strokes`: zoom 1 and the two boot zooms (STRK-01 says "at zoom 1 and
 *   at boot zoom"; the other vector zooms keep their measured widths on the page).
 * - `fault-ring` and `rail-vs-outline`: every zoom where machines draw as vectors (STRK-02 promises
 *   no stroke under a device pixel at any zoom; a rail is compared with an outline, which only
 *   exists there).
 * - `belt-dash`, `cap-in-cell` and `belt-band`: every zoom (belts draw at every zoom).
 * - `dot-in-cell`: zooms 0.25, 0.5 and 0.75 (`MARKER_BOUND_ZOOMS`), where dots grow.
 * - `overlay-rings` and `alert-ring`: `RINGS_ZOOMS`, 0.5 to 4. Which rule applies at which of those
 *   zooms is the grader's (`ringSidesPromisedAt`).
 */
export function propertyGradedAt(property: PropertyId, zoom: CaptureZoom): boolean {
  switch (property) {
    case 'outline-sides':
    case 'glyph-strokes':
      return machinesDrawnAsVectors(zoom) && outlineSidesPromisedAt(zoom);
    case 'fault-ring':
    case 'rail-vs-outline':
      return machinesDrawnAsVectors(zoom);
    case 'belt-dash':
    case 'cap-in-cell':
    case 'belt-band':
      return true;
    case 'dot-in-cell':
      return typeof zoom === 'number' && MARKER_BOUND_ZOOMS.includes(zoom);
    case 'overlay-rings':
    case 'alert-ring':
      return RINGS_ZOOMS.includes(zoom);
  }
}

/**
 * True where the ring properties hold a ring's four sides equal at the table width: zoom 1 and the
 * two boot zooms, the zooms STRK-01 names for outlines. At the other rings zooms only continuity
 * and the one-device-pixel floor are graded.
 */
export function ringSidesPromisedAt(zoom: CaptureZoom): boolean {
  return zoom === 1 || isBootZoom(zoom);
}

/**
 * Every cell where the property's subject is drawn and a requirement promises the property, in
 * boot order then zoom order.
 */
export function gradingCells(property: PropertyId): CaptureCell[] {
  const out: CaptureCell[] = [];
  for (const boot of CAPTURE_BOOTS) {
    for (const zoom of CAPTURE_ZOOMS) {
      if (!propertyGradedAt(property, zoom)) continue;
      out.push({ ...boot, zoom });
    }
  }
  return out;
}
