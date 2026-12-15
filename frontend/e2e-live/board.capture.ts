import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { PNG } from 'playwright-core/lib/utilsBundle';
import { addWorkBudget } from '../e2e/support/frameSampler';
import { pauseAndSettle, resumeIfPaused, transport } from './support/beltBoard';
import { CELL, HANDLE_OFFSET, INSET } from '../shared/geometry';
import { quantizedFrame, SIM_TICKS_PER_FRAME } from '../src/render/interp';
import { FRAMES } from '../src/render/faultBlink';
import { alertRingAlpha } from '../src/render/layers/machineState';
import { measureTileProperties } from './support/boardMeasure';
import { collectCaptureFacts, type CaptureFacts, type CaptureNode } from './support/captureFacts';
import { pauseAtFault } from './support/faultPause';
import {
  CAPTURE_BOOTS,
  CAPTURE_ROOT,
  CAPTURE_WAIT_OVERSHOOT_MS,
  CAPTURE_ZOOMS,
  MARKER_BOUND_ZOOMS,
  RINGS_ZOOMS,
  bootId,
  captureBootCeilingMs,
  captureDir,
  captureLimitProblems,
  zoomId,
  type CaptureEntry,
  type CaptureManifest,
  type CapturePass,
  type CaptureZoom,
} from './support/captureMatrix';
import { ZOOM_TOLERANCE, freeCanvasArea, hoverPoint, panBy, tilePlan, zoomTo, type TileOffset } from './support/captureZoom';
import {
  cameraOf,
  captureClip,
  clickAt,
  pointerTravel,
  expectRenderLoopAlive,
  readScene,
  resetToDemo,
  waitForAppReady,
  waitForCameraSettle,
  watchPageErrors,
} from './support/oracle';

// board.capture.ts - captures the demo board on the real host, one test per boot (pixel ratio and
// antialiasing setting), and measures each capture.
//
// Each test opens its own browser context at the boot's pixel ratio (an `off` boot adds the dev-only
// flag from `src/render/testAntialias.ts` that turns antialiasing off; a `shipped` boot loads the
// app as it ships, antialiased), brings the shared host back
// to the demo board, reloads so the board's own fit runs, fits again through the Fit control once
// the web fonts have settled, pauses through the toolbar and pins the
// render clock so nothing moves between the model read and the capture. Then for each zoom it
// sets the camera through the shipped controls (`captureZoom.ts`). Where the board overflows the
// viewport it pans to further tiles (`tilePlan`), tile 0 being the zoom's own camera. At each tile
// it checks render health, takes one viewport capture, reads the facts the capture is measured
// against, and measures every graded property (`measureTileProperties`) for the subjects whose
// whole sampling area is clear there. It writes the PNGs
// (`z-<zoom>-t<tile>.png`), each capture's facts (`z-<zoom>-t<tile>.facts.json`) and `manifest.json` under `test-results/capture/<boot id>/`, entries
// in zoom order then tile order, which the grading project (`board-grade.capture.ts`) reads.
//
// TWO PASSES. Pause drains the board before it holds, so the captures above have no item in flight.
// That keeps item dots off every belt measurement, and leaves the dot check nothing to read. So once
// every zoom is captured, the test plays the board until items are on the belts, holds it with one
// Step (one tick, then held, with the items where they are), pins the render clock to that tick and
// captures the dot zooms again (`MARKER_BOUND_ZOOMS`, PNGs `z-<zoom>-items-t<tile>.png`). Each entry
// records its pass, and the grading project grades `dot-in-cell` from the items pass and every other
// property from the board pass (`capturePassFor`).
//
// THE RINGS PASS. Neither pass above moves the pointer onto the board or selects anything, so the
// hover ring, the selection outline, the rotate handle and a faulted machine's alert ring never
// appear in them. Once the items pass is done, the test holds the board on a tick where a machine
// reads FAULTED (`pauseAtFault`: Pause, then Step until one does), picks that machine and two
// others near it, selects one with a click on its centre and, at each zoom in `RINGS_ZOOMS`, pans
// the three into the free canvas, rests the real pointer on the third (a one-cell idle machine, so
// its hover ring sits beside its own outline) and pins the render clock where the alert ring's
// blink is at least 0.75 of the way up. It writes `z-<zoom>-rings-t<tile>.png`, the facts beside
// each and manifest entries marked `pass: 'rings'`. When the three don't fit the free canvas at
// once (the full-screen boot zoom and 4), each gets a tile of its own. Everything here goes
// through the shipped pointer path and the shipped Step control; nothing draws a ring the app
// wouldn't. The earlier passes' captures, facts and entries are written before this pass starts.
//
// THE TIME LIMIT. A test's limit is the config's 90 s, plus the budget every wait adds for itself
// (`addWaitBudget`, `addFrameBudget`), plus two measured shares added here with `addWorkBudget`:
// `BOOT_WORK_BUDGET_MS` once, for the boot, and `TILE_WORK_BUDGET_MS` once per tile, for whatever
// the tile spends beyond its waits' budgets. Without the two shares the boot and the tiles' overrun
// came out of the 90 s, and on CI run 45022991094 the ratio-2 test with antialiasing on ran out
// after zoom 4. Each boot logs `CAPTURE_BOOT ... uncoveredMs=` and each zoom `CAPTURE_TILES ...
// uncoveredMsMax=`, the numbers the two shares are derived from, so a CI log is enough to check them.
//
// THE CEILING. Those budgets are sized for a far slower runner than any seen, so on their own they
// let a boot's limit grow to about 27 minutes, and a wedged browser late in a boot burned all of it.
// So the limit is also held under the boot's ceiling (`CAPTURE_BOOT_CEILING_MS`: its slowest
// measured wall time, doubled), less `CAPTURE_WAIT_OVERSHOOT_MS` for the one wait that may be
// running when the limit is next held. `hold` does that after every step that can add a budget, and
// fails when one stretch of waits added more than the overshoot, so the ceiling can't be crossed by
// more than the test allows for. The ceilings and the rest of the run fit inside the config's
// `globalTimeout` (`captureLimitProblems`, checked below when this file loads), so a wedged boot hits
// its own limit, which names it, before the global one, which doesn't.
//
// No capture is compared with a stored image. Every check is a measured property, graded in the
// grading project. This test fails only on broken plumbing: a page error, a render loop that
// stopped, a zoom that didn't land, a pan that didn't land, a canvas backing store that isn't its
// client size times the boot's ratio (a board the browser stretches), a live antialiasing state
// (the WebGL context's `antialias` attribute and its SAMPLES) that disagrees with the boot, or a
// capture with no machine in it.

/** The viewport every boot captures, in CSS px. */
const VIEWPORT = { width: 1600, height: 1000 } as const;

/**
 * The test-limit share each tile gets for the time it spends beyond the budgets its waits add:
 * the zoom or pan gesture and its settle (which add none), reading the facts, decoding and measuring
 * the capture, writing the files, and any overrun of the render health check and the capture past
 * their own frame budgets (4.4 s and 11.9 s at `FLOOR_FPS`).
 *
 * Measured on this machine on one core under a 50% CPU quota with the 4-CPU shim, the slowest
 * setting at which the render health check still holds (at 25% the board draws under one frame a
 * second, far below the 3.5 floor). A ratio-2 tile there takes about 1.6 times as long as on the
 * slow runner of CI run 45022991094 (30 to 32 s against 19 to 21). Over two runs that covered both
 * ratio-2 boots, the slowest tile spent 16.65 s beyond its waits' budgets (antialiasing on,
 * full-screen boot zoom). Doubled that is 33.3 s, rounded up to 35.
 */
const TILE_WORK_BUDGET_MS = 35_000;

/** What `TILE_WORK_BUDGET_MS` pays for, as each tile's budget annotation names it. */
const TILE_WORK = 'the zoom or pan and its settle, the facts read, decode, measure and write';

/**
 * The test-limit share for the boot: opening the page, loading the demo, reloading so the fit runs,
 * and pausing. None of those waits adds a budget, and most of the time is the page's own start-up,
 * which scales with the machine. The slowest boot measured at the setting above was 87.7 s (ratio 2,
 * antialiasing on). Doubled that is 175.4 s, rounded up to 180.
 */
const BOOT_WORK_BUDGET_MS = 180_000;

/**
 * The test-limit share for the items pass's hold: playing until items are on the belts, the Step and
 * the settle. None of those waits adds a budget. Locally the board shows 12 dots within about 2 s of
 * Play; 30 s leaves room for a runner several times slower.
 */
const ITEMS_WORK_BUDGET_MS = 30_000;

/**
 * How many item dots the board must show before the items pass holds it. The demo timer feeds one
 * item every 8 ticks and a playing board shows 13 to 19, so 12 spreads them over several belts, and
 * some sit clear of machines, cables and belt end plugs at every dot zoom.
 */
const ITEMS_PASS_MIN_DOTS = 12;

/**
 * The test-limit share for the rings pass's hold: Pause, up to `FAULT_STEP_BOUND` Steps until a
 * machine reads FAULTED, picking the three machines, and the click that selects one. None of those
 * waits adds a budget (`pauseAtFault` is called with `ownBudget: false`). The slowest hold measured
 * was 446.2 s (`CAPTURE_RINGS ... holdMs=`: ratio 2 with antialiasing on, 279 Steps, on one core
 * under a 75% CPU quota; a normal local run takes 40 to 46 s for 151 to 255 Steps). Doubled that is
 * 892.4 s, rounded up to 895.
 */
const RINGS_WORK_BUDGET_MS = 895_000;

/** What the rings pass's share pays for, as its budget annotation names it. */
const RINGS_WORK = 'Pause, Step to a faulted tick, pick the three machines and select one';

/** Model state bytes for an idle and a backed-up machine (`protocol/kinds.ts` `state_tag`). */
const STATE_IDLE = 0;
const STATE_BACKED_UP = 3;

/**
 * Room kept around the three machines when they are panned into the free canvas, in world px: the
 * alert ring's outer edge (3u out, 1u half-width), the rotate handle past the selection's top-right
 * corner (6 px out and its 9 px hover halo) and the measurers' sample margin past each.
 */
const RINGS_ROOM_WORLD = 20;

/** And in CSS px, past that: the tile plan's margin, so no subject sits on the free area's edge. */
const RINGS_ROOM_CSS = 12;

/** The three machines the rings pass shows: one faulted, one selected, one under the pointer. */
interface RingTargets {
  fault: CaptureNode;
  select: CaptureNode;
  hover: CaptureNode;
}

/** A node's footprint in world px. */
function worldBox(n: CaptureNode): { x0: number; y0: number; x1: number; y1: number } {
  const xs = n.cells.map(([x]) => x);
  const ys = n.cells.map(([, y]) => y);
  return { x0: Math.min(...xs) * CELL, y0: Math.min(...ys) * CELL, x1: (Math.max(...xs) + 1) * CELL, y1: (Math.max(...ys) + 1) * CELL };
}

/**
 * Where the delete control a selected machine shows sits, in world px, at camera scale `zoom`: a
 * 32 CSS px square 6 CSS px outside the selection ring's top-left corner (`placeDeleteAnchor` in
 * `App.tsx`, its first place). It keeps its CSS size at every zoom, so at 0.5 it covers 64 world px.
 */
function deleteControlBox(select: CaptureNode, zoom: number): { x0: number; y0: number; x1: number; y1: number } {
  const b = worldBox(select);
  const ringL = b.x0 + INSET;
  const ringT = b.y0 + INSET;
  return { x0: ringL - (HANDLE_OFFSET + 32) / zoom, y0: ringT - HANDLE_OFFSET / zoom, x1: ringL - HANDLE_OFFSET / zoom, y1: ringT + (32 - HANDLE_OFFSET) / zoom };
}

/**
 * Pick the rings pass's three machines from the facts read on the faulted tick: the first faulted
 * machine; to hover, a one-cell idle machine (its hover ring sits beside its own outline, in the
 * same ink, and an idle chassis is drawn in that ink); to select, an idle or backed-up machine
 * (drawn in the board's grey ramp, so the selection's blue reads apart from it) whose delete
 * control lands on neither of the other two at any rings zoom. Of every hover and select pair, the
 * one whose box with the faulted machine is smallest, so the three fit one viewport at as many
 * zooms as they can; of two the same size, the squarer. Remaining ties go to the lower ids.
 */
function pickRingTargets(facts: CaptureFacts, faultedIds: readonly number[], zooms: readonly number[]): RingTargets {
  const machines = facts.nodes.filter((n) => !n.isLabel && n.cells.length > 0).sort((a, b) => a.id - b.id);
  const fault = machines.find((n) => faultedIds.includes(n.id));
  if (fault === undefined) throw new Error(`rings pass: no faulted machine among ${faultedIds.join(',')} in the facts`);
  const hovers = machines.filter((n) => n.id !== fault.id && n.cells.length === 1 && n.state === STATE_IDLE);
  if (hovers.length === 0) throw new Error(`rings pass: no idle one-cell machine to hover at tick ${facts.tick}`);
  const grown = (b: { x0: number; y0: number; x1: number; y1: number }) => ({ x0: b.x0 - RINGS_ROOM_WORLD, y0: b.y0 - RINGS_ROOM_WORLD, x1: b.x1 + RINGS_ROOM_WORLD, y1: b.y1 + RINGS_ROOM_WORLD });
  const meets = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  let best: { hover: CaptureNode; select: CaptureNode; area: number; side: number } | null = null;
  for (const hover of hovers) {
    for (const select of machines) {
      if (select.id === fault.id || select.id === hover.id) continue;
      if (select.state !== STATE_IDLE && select.state !== STATE_BACKED_UP) continue;
      const others = [grown(worldBox(fault)), grown(worldBox(hover))];
      if (zooms.some((z) => others.some((o) => meets(deleteControlBox(select, z), o)))) continue;
      const boxes = [fault, hover, select].map(worldBox);
      const w = Math.max(...boxes.map((b) => b.x1)) - Math.min(...boxes.map((b) => b.x0));
      const h = Math.max(...boxes.map((b) => b.y1)) - Math.min(...boxes.map((b) => b.y0));
      // The smaller box first, then the squarer one, which fits the wide free canvas at more zooms.
      if (best === null || w * h < best.area || (w * h === best.area && Math.max(w, h) < best.side)) best = { hover, select, area: w * h, side: Math.max(w, h) };
    }
  }
  if (best === null) throw new Error(`rings pass: no idle machine to select at tick ${facts.tick} whose delete control clears the faulted and the hovered machine`);
  return { fault, select: best.select, hover: best.hover };
}

/**
 * The render clock to pin so the faulted machine's alert ring is drawn near the top of its blink:
 * the first clock value at or after `from` whose frame gives the highest alpha over one loop
 * (0.80, the peak). `alertRingAlpha` is the machine layer's own cadence, keyed on the machine's
 * origin cell, which for an unturned machine is its top-left footprint cell.
 */
function alertPeakClock(from: number, fault: CaptureNode): { clock: number; alpha: number } {
  const ox = Math.min(...fault.cells.map(([x]) => x));
  const oy = Math.min(...fault.cells.map(([, y]) => y));
  let best = { clock: from, alpha: -1 };
  for (let n = from; n < from + FRAMES * SIM_TICKS_PER_FRAME; n++) {
    const alpha = alertRingAlpha(quantizedFrame(n), ox, oy);
    if (alpha > best.alpha) best = { clock: n, alpha };
  }
  return best;
}

/**
 * After a Step, wait until the toolbar offers Play and two reads 200 ms apart see the same tick.
 * Answers that tick.
 */
async function settleHeldTick(page: Page, what: string): Promise<number> {
  await expect(transport(page), `${what}: the Step held the board (the toggle offers Play)`).toHaveAttribute('aria-label', 'Play');
  let heldAt = -1;
  await expect
    .poll(
      async () => {
        const t = (await readScene(page)).tick;
        const settled = t === heldAt;
        heldAt = t;
        return settled;
      },
      { message: `${what}: the host stopped ticking after the Step`, intervals: [200], timeout: 10_000 },
    )
    .toBe(true);
  return heldAt;
}

// The ceilings must fit the global limit before any boot runs.
const LIMIT_PROBLEMS = captureLimitProblems();
if (LIMIT_PROBLEMS.length > 0) throw new Error(`board.capture.ts: the capture time limits don't add up: ${LIMIT_PROBLEMS.join('; ')}`);

for (const boot of CAPTURE_BOOTS) {
  test(`capture dpr=${boot.dpr} aa=${boot.aa}`, async ({ browser }, testInfo) => {
    const id = bootId(boot);
    const ceilingMs = captureBootCeilingMs(boot);
    const heldCap = ceilingMs - CAPTURE_WAIT_OVERSHOOT_MS;
    testInfo.annotations.push({ type: 'capture-ceiling', description: `${id}: the limit is held at or under ${heldCap} ms, the boot's ${ceilingMs} ms ceiling less ${CAPTURE_WAIT_OVERSHOOT_MS} ms for one wait` });
    // `heldAt` is the limit as the last hold left it, so `testInfo.timeout - heldAt` is what the waits
    // since then added. `waitsGranted` sums those, unclamped, for the logs' uncovered-time figures.
    let heldAt = testInfo.timeout;
    let waitsGranted = 0;
    let waitStretchMaxMs = 0;
    const hold = (where: string) => {
      const grown = testInfo.timeout - heldAt;
      waitsGranted += grown;
      waitStretchMaxMs = Math.max(waitStretchMaxMs, grown);
      expect(grown, `${where}: the waits since the last hold added ${grown} ms to the limit, more than the ${CAPTURE_WAIT_OVERSHOOT_MS} ms the ceiling keeps for them`).toBeLessThanOrEqual(CAPTURE_WAIT_OVERSHOOT_MS);
      if (testInfo.timeout > heldCap) testInfo.setTimeout(heldCap);
      heldAt = testInfo.timeout;
    };
    /** Add a measured work share, then hold the limit under the ceiling. */
    const share = (ms: number, reason: string) => {
      addWorkBudget(ms, reason);
      heldAt += ms;
      hold(reason);
    };
    share(BOOT_WORK_BUDGET_MS, `${id}: open, load the demo, reload and pause`);
    const testStart = Date.now();
    const bootStart = testStart;
    const grantedAtBootStart = waitsGranted;
    const dir = captureDir(boot);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });

    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: VIEWPORT,
      deviceScaleFactor: boot.dpr,
    });
    const page = await context.newPage();
    const errors = watchPageErrors(page);
    let paused = false;
    try {
      await page.goto(boot.aa === 'off' ? '/?fab-test-no-antialias' : '/');
      await waitForAppReady(page);
      hold(`${id} boot: the first page load`);
      // The host is shared, so whatever ran before may have left another board. Load the demo,
      // then reload: the board's fit runs only at boot, and LoadDemo keeps the old camera.
      await resetToDemo(page);
      hold(`${id} boot: the demo load`);
      await page.reload();
      await waitForAppReady(page);
      await waitForCameraSettle(page);
      hold(`${id} boot: the reload`);
      // The board's own fit ran once, on the first packet after the reload, and read the palette's
      // width as it was then. The chrome's web fonts can land after that fit and move the palette
      // by a few CSS px (plan 107-10 measured x -733 against -737.796875 in dpr-follow.spec.ts), and
      // every zoom below starts from this camera, so the sub-pixel phase of every capture, and with
      // it which side reads odd, would hang on font timing. Once the fonts have settled, fit again
      // through the shipped Fit control: the same fit body the boot ran (NAV-01), now reading the
      // settled palette.
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const fitAtBoot = await cameraOf(page);
      await page.getByRole('button', { name: 'Fit factory to view' }).click();
      await waitForCameraSettle(page);
      const fitAfterFonts = await cameraOf(page);
      hold(`${id} boot: the refit after the fonts`);

      await resumeIfPaused(page);
      const pausedAt = await pauseAndSettle(page, id);
      paused = true;
      hold(`${id} boot: the pause`);
      await page.evaluate((n) => {
        const hook = (window as unknown as { __fabrico?: { pinClock(n: number | null): void } }).__fabrico;
        if (hook === undefined) throw new Error('window.__fabrico is not installed');
        hook.pinClock(n);
      }, pausedAt);

      const bootScale = (await cameraOf(page)).scale;
      const bootMs = Date.now() - bootStart;
      // As for a tile: the boot's time beyond the budgets its waits added is what BOOT_WORK_BUDGET_MS covers.
      console.log(
        `CAPTURE_BOOT ${id} bootMs=${bootMs} uncoveredMs=${bootMs - (waitsGranted - grantedAtBootStart)} bootBudgetMs=${BOOT_WORK_BUDGET_MS} ceilingMs=${ceilingMs} refitMoved=${fitAfterFonts.x - fitAtBoot.x},${fitAfterFonts.y - fitAtBoot.y},${fitAfterFonts.scale - fitAtBoot.scale}`,
      );
      const entries: CaptureEntry[] = [];
      /** Capture one zoom in one pass: every tile of it, measured, as manifest entries. */
      const captureAt = async (zoom: CaptureZoom, pass: CapturePass, heldTick: number): Promise<void> => {
        const zid = zoomId(zoom);
        const where = pass === 'items' ? `${zid} items` : zid;
        const zoomStart = Date.now();
        let gestureMsMax = 0;
        let workMsMax = 0;
        let uncoveredMsMax = 0;
        // Tile 0's share is given before the zoom gesture, each later tile's before its pan.
        share(TILE_WORK_BUDGET_MS, `${id} zoom=${where} tile=0: ${TILE_WORK}`);
        let tileStart = Date.now();
        let grantedAtTileStart = waitsGranted;
        const zoomGestureStart = tileStart;
        const zoomCamera = zoom === 'boot' ? await cameraOf(page) : await zoomTo(page, zoom);
        hold(`${id} zoom=${where}: the zoom gesture`);
        gestureMsMax = Date.now() - zoomGestureStart;
        if (zoom !== 'boot') {
          expect(Math.abs(zoomCamera.scale - zoom), `${id} zoom=${where}: the camera landed on the zoom asked for`).toBeLessThanOrEqual(ZOOM_TOLERANCE);
        }
        // The tile plan is made from tile 0's facts: where the board and the chrome sit at the
        // zoom's own camera.
        let plan: TileOffset[] = [{ dx: 0, dy: 0 }];
        let at: TileOffset = { dx: 0, dy: 0 };
        for (let tile = 0; tile < plan.length; tile++) {
          const label = `${id} zoom=${where} tile=${tile}`;
          let camera = zoomCamera;
          if (tile > 0) {
            const want = plan[tile];
            share(TILE_WORK_BUDGET_MS, `${label}: ${TILE_WORK}`);
            const panStart = Date.now();
            tileStart = panStart;
            grantedAtTileStart = waitsGranted;
            // A pan wheel moves the board by minus its delta (`camera.ts` onWheel, pan branch).
            camera = await panBy(page, -(want.dx - at.dx), -(want.dy - at.dy));
            hold(`${label}: the pan`);
            gestureMsMax = Math.max(gestureMsMax, Date.now() - panStart);
            at = want;
            expect(camera.scale, `${label}: a pan keeps the zoom's scale`).toBe(zoomCamera.scale);
            const off = Math.max(Math.abs(camera.x - (zoomCamera.x + want.dx)), Math.abs(camera.y - (zoomCamera.y + want.dy)));
            expect(off, `${label}: the pan landed the board where the tile plan put it (CSS px off)`).toBeLessThanOrEqual(1e-6);
          }
          // The held-board health check waits for the ticker to finish two frames, so by the time
          // it passes the board has been drawn at the new camera.
          errors.assertNone(label);
          await expectRenderLoopAlive(page, label, { boardHeld: true });
          hold(`${label}: the render health check`);

          const png = `${id}/z-${zid}${pass === 'items' ? '-items' : ''}-t${tile}.png`;
          const buf = await captureClip(page, { x: 0, y: 0, ...VIEWPORT }, join(CAPTURE_ROOT, png));
          hold(`${label}: the capture`);
          const workStart = Date.now();
          const facts = await page.evaluate(collectCaptureFacts);

          expect(facts.camera, `${label}: the camera didn't move between the pan and the capture`).toEqual(camera);
          expect(facts.dpr, `${label}: the page reads the boot's pixel ratio`).toBe(boot.dpr);
          // A board drawn at a lower ratio and stretched by the browser still screenshots at the
          // viewport's device size, so the size check below can't see it. The backing store can.
          expect(
            [facts.backing.width, facts.backing.height],
            `${label}: the canvas backing store is its client size times the boot's ratio, so the browser doesn't stretch the board`,
          ).toEqual([Math.round(facts.client.width * boot.dpr), Math.round(facts.client.height * boot.dpr)]);
          expect(facts.gl, `${label}: the live WebGL context's antialiasing matches the boot`).toEqual(
            boot.aa === 'shipped' ? { antialias: true, samples: expect.any(Number) } : { antialias: false, samples: 0 },
          );
          if (boot.aa === 'shipped') expect(facts.gl.samples, `${label}: an antialiased context has samples`).toBeGreaterThan(0);
          expect(facts.tick, `${label}: the board is still held on the tick it stopped on`).toBe(heldTick);

          const image = PNG.sync.read(buf);
          expect([image.width, image.height], `${label}: the capture is the viewport in device px`).toEqual([
            Math.round(VIEWPORT.width * boot.dpr),
            Math.round(VIEWPORT.height * boot.dpr),
          ]);
          if (tile === 0) plan = tilePlan(facts, VIEWPORT);
          // The facts beside the PNG, so a capture can be measured again without the app.
          writeFileSync(join(CAPTURE_ROOT, png.replace(/\.png$/, '.facts.json')), `${JSON.stringify(facts)}\n`);
          const measured = measureTileProperties(image, facts);
          expect(measured.scene.length, `${label}: the scene has machines`).toBeGreaterThan(0);
          if (plan.length === 1) expect(measured.measurements['outline-sides'].length, `${label}: the capture has machines clear of chrome to measure`).toBeGreaterThan(0);

          entries.push({
            cell: { ...boot, zoom },
            pass,
            zoomId: zid,
            tile,
            png,
            bootScale,
            camera: facts.camera,
            dpr: facts.dpr,
            backing: facts.backing,
            client: facts.client,
            gl: facts.gl,
            tick: facts.tick,
            scene: measured.scene,
            subjects: measured.subjects,
            measurements: measured.measurements,
          });
          const tileEnd = Date.now();
          workMsMax = Math.max(workMsMax, tileEnd - workStart);
          // What the tile spent beyond the budgets its waits added: the share TILE_WORK_BUDGET_MS covers.
          hold(`${label}: the facts read and the measure`);
          uncoveredMsMax = Math.max(uncoveredMsMax, tileEnd - tileStart - (waitsGranted - grantedAtTileStart));
        }
        // `uncoveredMsMax` is what TILE_WORK_BUDGET_MS is derived from: read it off a CI run.
        console.log(
          `CAPTURE_TILES ${id} zoom=${where} tiles=${plan.length} scale=${zoomCamera.scale} zoomMs=${Date.now() - zoomStart} gestureMsMax=${gestureMsMax} workMsMax=${workMsMax} uncoveredMsMax=${uncoveredMsMax} workBudgetMs=${TILE_WORK_BUDGET_MS}`,
        );
      };
      for (const zoom of CAPTURE_ZOOMS) await captureAt(zoom, 'board', pausedAt);

      // THE ITEMS PASS. Pause drains the board before it holds, so the board pass above has no item
      // in flight, which keeps dots off every belt measurement. Item dots are graded on a second
      // hold: play until items are on the belts, then take one Step, which runs one tick and holds
      // with the items where they are. The dot zooms are captured again on that hold.
      share(ITEMS_WORK_BUDGET_MS, `${id}: play until items are on the belts, then hold them with one Step`);
      await page.evaluate(() => (window as unknown as { __fabrico?: { pinClock(n: number | null): void } }).__fabrico?.pinClock(null));
      await resumeIfPaused(page);
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __fabrico: { itemDots(): unknown[] } }).__fabrico.itemDots().length), {
          message: `${id}: items reach the belts while the board plays`,
          intervals: [200],
          timeout: 30_000,
        })
        .toBeGreaterThanOrEqual(ITEMS_PASS_MIN_DOTS);
      await page.getByRole('button', { name: 'Step' }).click();
      const steppedAt = await settleHeldTick(page, `${id} items pass`);
      await page.evaluate((n) => {
        const hook = (window as unknown as { __fabrico?: { pinClock(n: number | null): void } }).__fabrico;
        if (hook === undefined) throw new Error('window.__fabrico is not installed');
        hook.pinClock(n);
      }, steppedAt);
      hold(`${id} items pass: the Step`);
      for (const zoom of MARKER_BOUND_ZOOMS) await captureAt(zoom, 'items', steppedAt);

      // THE RINGS PASS (see the file header).
      const ringsStart = Date.now();
      const grantedAtRingsStart = waitsGranted;
      share(RINGS_WORK_BUDGET_MS, `${id}: ${RINGS_WORK}`);
      await page.evaluate(() => (window as unknown as { __fabrico?: { pinClock(n: number | null): void } }).__fabrico?.pinClock(null));
      await resumeIfPaused(page);
      const faultedAt = await pauseAtFault(page, { what: `${id} rings pass`, ownBudget: false });
      const faultTick = faultedAt.tick;
      const atFault = await page.evaluate(collectCaptureFacts);
      const targets = pickRingTargets(
        atFault,
        faultedAt.faulted.map((n) => n.id),
        RINGS_ZOOMS.map((z) => (z === 'boot' ? bootScale : z)),
      );
      const hoverCell = { cx: targets.hover.cells[0][0], cy: targets.hover.cells[0][1] };
      /** Pan so the boxes sit centred in the canvas area chrome leaves free. Answers the camera after. */
      const panToCentre = async (facts: CaptureFacts, nodes: readonly CaptureNode[], what: string) => {
        const cam = facts.camera;
        const boxes = nodes.map(worldBox);
        const x0 = (Math.min(...boxes.map((b) => b.x0)) - RINGS_ROOM_WORLD) * cam.scale + cam.x - RINGS_ROOM_CSS;
        const y0 = (Math.min(...boxes.map((b) => b.y0)) - RINGS_ROOM_WORLD) * cam.scale + cam.y - RINGS_ROOM_CSS;
        const x1 = (Math.max(...boxes.map((b) => b.x1)) + RINGS_ROOM_WORLD) * cam.scale + cam.x + RINGS_ROOM_CSS;
        const y1 = (Math.max(...boxes.map((b) => b.y1)) + RINGS_ROOM_WORLD) * cam.scale + cam.y + RINGS_ROOM_CSS;
        const free = freeCanvasArea(facts, VIEWPORT);
        const fits = x1 - x0 <= free.x1 - free.x0 && y1 - y0 <= free.y1 - free.y0;
        const dx = Math.round((free.x0 + free.x1) / 2 - (x0 + x1) / 2);
        const dy = Math.round((free.y0 + free.y1) / 2 - (y0 + y1) / 2);
        // A pan wheel moves the board by minus its delta (`camera.ts` onWheel, pan branch).
        const after = dx === 0 && dy === 0 ? cam : await panBy(page, -dx, -dy);
        const off = Math.max(Math.abs(after.x - (cam.x + dx)), Math.abs(after.y - (cam.y + dy)));
        expect(off, `${what}: the pan landed the board where it was aimed (CSS px off)`).toBeLessThanOrEqual(1e-6);
        return { camera: after, fits };
      };
      // Select through the shipped pointer path: a click on the machine's centre at zoom 1, where
      // the centre of any machine lies outside every port's 12 px hit radius, panned clear of the
      // chrome first.
      {
        await zoomTo(page, 1);
        const atOne = await page.evaluate(collectCaptureFacts);
        const { camera } = await panToCentre(atOne, [targets.select], `${id} rings pass: before the select`);
        const b = worldBox(targets.select);
        const cx = ((b.x0 + b.x1) / 2) * camera.scale + camera.x + atOne.clientRect.left;
        const cy = ((b.y0 + b.y1) / 2) * camera.scale + camera.y + atOne.clientRect.top;
        await clickAt(page, cx, cy);
        await expect
          .poll(() => page.evaluate(() => (window as unknown as { __fabrico: { selectedNode(): number | null } }).__fabrico.selectedNode()), {
            message: `${id} rings pass: the click selected machine ${targets.select.id}`,
            intervals: [100, 250, 500],
            timeout: 10_000,
          })
          .toBe(targets.select.id);
      }
      const ringsHoldMs = Date.now() - ringsStart;
      const ringsHoldUncoveredMs = ringsHoldMs - (waitsGranted - grantedAtRingsStart);
      const peak = alertPeakClock(faultTick, targets.fault);
      await page.evaluate((n) => {
        const hook = (window as unknown as { __fabrico?: { pinClock(n: number | null): void } }).__fabrico;
        if (hook === undefined) throw new Error('window.__fabrico is not installed');
        hook.pinClock(n);
      }, peak.clock);
      hold(`${id} rings pass: the faulted tick and the select`);
      console.log(
        `CAPTURE_RINGS ${id} faultTick=${faultTick} fault=${targets.fault.id} select=${targets.select.id} hover=${targets.hover.id} hoverCell=${hoverCell.cx},${hoverCell.cy} pinClock=${peak.clock} alpha=${peak.alpha} holdMs=${ringsHoldMs} holdUncoveredMs=${ringsHoldUncoveredMs} holdBudgetMs=${RINGS_WORK_BUDGET_MS}`,
      );
      for (const zoom of RINGS_ZOOMS) {
        const zid = zoomId(zoom);
        const zoomStart = Date.now();
        let uncoveredMsMax = 0;
        share(TILE_WORK_BUDGET_MS, `${id} zoom=${zid} rings tile=0: ${TILE_WORK}`);
        let tileStart = Date.now();
        let grantedAtTileStart = waitsGranted;
        const zoomCamera = await zoomTo(page, zoom === 'boot' ? bootScale : zoom);
        hold(`${id} zoom=${zid} rings: the zoom gesture`);
        expect(Math.abs(zoomCamera.scale - (zoom === 'boot' ? bootScale : zoom)), `${id} zoom=${zid} rings: the camera landed on the zoom asked for`).toBeLessThanOrEqual(ZOOM_TOLERANCE);
        // The facts after the zoom: the inspector dock is open by now, so the free area is the one
        // the captures see.
        const atZoom = await page.evaluate(collectCaptureFacts);
        const all = [targets.fault, targets.select, targets.hover];
        const together = await panToCentre(atZoom, all, `${id} zoom=${zid} rings: the pan to all three`);
        const groups: CaptureNode[][] = together.fits ? [all] : all.map((n) => [n]);
        for (let tile = 0; tile < groups.length; tile++) {
          const label = `${id} zoom=${zid} rings tile=${tile}`;
          let camera = together.camera;
          if (tile > 0 || !together.fits) {
            if (tile > 0) {
              share(TILE_WORK_BUDGET_MS, `${label}: ${TILE_WORK}`);
              tileStart = Date.now();
              grantedAtTileStart = waitsGranted;
            }
            const here = await page.evaluate(collectCaptureFacts);
            camera = (await panToCentre(here, groups[tile], `${label}: the pan`)).camera;
          }
          hold(`${label}: the pan`);
          expect(camera.scale, `${label}: a pan keeps the zoom's scale`).toBe(zoomCamera.scale);
          // Rest the real pointer on the hovered machine, clear of every nub's hit radius, when this
          // tile holds it, and off the board when it doesn't, so a tile never shows a hover ring on
          // some other machine.
          const holdsHover = groups[tile].includes(targets.hover);
          if (holdsHover) {
            const hp = hoverPoint(atZoom, targets.hover, camera.scale);
            await pointerTravel(page, hp.x * camera.scale + camera.x + atZoom.clientRect.left, hp.y * camera.scale + camera.y + atZoom.clientRect.top);
          } else {
            await page.getByRole('button', { name: 'Step' }).hover();
          }
          errors.assertNone(label);
          await expectRenderLoopAlive(page, label, { boardHeld: true });
          hold(`${label}: the render health check`);

          const png = `${id}/z-${zid}-rings-t${tile}.png`;
          const buf = await captureClip(page, { x: 0, y: 0, ...VIEWPORT }, join(CAPTURE_ROOT, png));
          hold(`${label}: the capture`);
          const facts = await page.evaluate(collectCaptureFacts);
          expect(facts.camera, `${label}: the camera didn't move between the pan and the capture`).toEqual(camera);
          expect(facts.dpr, `${label}: the page reads the boot's pixel ratio`).toBe(boot.dpr);
          expect(
            [facts.backing.width, facts.backing.height],
            `${label}: the canvas backing store is its client size times the boot's ratio, so the browser doesn't stretch the board`,
          ).toEqual([Math.round(facts.client.width * boot.dpr), Math.round(facts.client.height * boot.dpr)]);
          expect(facts.gl, `${label}: the live WebGL context's antialiasing matches the boot`).toEqual(
            boot.aa === 'shipped' ? { antialias: true, samples: expect.any(Number) } : { antialias: false, samples: 0 },
          );
          if (boot.aa === 'shipped') expect(facts.gl.samples, `${label}: an antialiased context has samples`).toBeGreaterThan(0);
          expect(facts.tick, `${label}: the board is still held on the faulted tick`).toBe(faultTick);
          expect(facts.selectedNode, `${label}: machine ${targets.select.id} is still selected`).toBe(targets.select.id);
          // The gesture layer asked the overlay to ring the hovered machine's cell, and no other,
          // so a ring the grader reads there is the hover ring this tile set out to show.
          if (holdsHover) expect(facts.hoveredCell, `${label}: the pointer hovers machine ${targets.hover.id}'s cell`).toEqual(hoverCell);
          else expect(facts.hoveredCell, `${label}: with the pointer off the board, no cell is hovered`).toBeNull();
          expect(facts.nodes.find((n) => n.id === targets.fault.id)?.state, `${label}: machine ${targets.fault.id} still reads FAULTED`).toBe(2);
          const image = PNG.sync.read(buf);
          expect([image.width, image.height], `${label}: the capture is the viewport in device px`).toEqual([
            Math.round(VIEWPORT.width * boot.dpr),
            Math.round(VIEWPORT.height * boot.dpr),
          ]);
          writeFileSync(join(CAPTURE_ROOT, png.replace(/\.png$/, '.facts.json')), `${JSON.stringify(facts)}\n`);
          // The ring targets are what this pass set out to show, so a ring the app failed to draw is
          // still a subject and is graded as missing.
          const measured = measureTileProperties(image, facts, { hover: targets.hover.id, select: targets.select.id, fault: targets.fault.id, faultAlpha: peak.alpha });
          expect(measured.scene.length, `${label}: the scene has machines`).toBeGreaterThan(0);
          entries.push({
            cell: { ...boot, zoom },
            pass: 'rings',
            zoomId: zid,
            tile,
            png,
            bootScale,
            camera: facts.camera,
            dpr: facts.dpr,
            backing: facts.backing,
            client: facts.client,
            gl: facts.gl,
            tick: facts.tick,
            scene: measured.scene,
            subjects: measured.subjects,
            measurements: measured.measurements,
          });
          const tileEnd = Date.now();
          hold(`${label}: the facts read and the measure`);
          uncoveredMsMax = Math.max(uncoveredMsMax, tileEnd - tileStart - (waitsGranted - grantedAtTileStart));
          console.log(`CAPTURE_RINGS_TILE ${label} hovered=${JSON.stringify(facts.hoveredCell)} rotate=${JSON.stringify(facts.rotateHandle)}`);
        }
        console.log(`CAPTURE_TILES ${id} zoom=${zid} rings tiles=${groups.length} scale=${zoomCamera.scale} zoomMs=${Date.now() - zoomStart} uncoveredMsMax=${uncoveredMsMax} workBudgetMs=${TILE_WORK_BUDGET_MS}`);
      }
      await page.getByRole('button', { name: 'Step' }).hover();
      console.log(`CAPTURE_RINGS_DONE ${id} ringsMs=${Date.now() - ringsStart}`);
      const manifest: CaptureManifest = { boot, entries };
      writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      errors.assertNone(`${id} after the last capture`);
      // What the ceiling is checked against on a CI log: the boot's wall time and the largest stretch of waits.
      console.log(`CAPTURE_LIMIT ${id} elapsedMs=${Date.now() - testStart} ceilingMs=${ceilingMs} waitStretchMaxMs=${waitStretchMaxMs} overshootMs=${CAPTURE_WAIT_OVERSHOOT_MS}`);
    } finally {
      // The host is shared by every boot and every later suite: free the render clock and play.
      await page
        .evaluate(() => (window as unknown as { __fabrico?: { pinClock(n: number | null): void } }).__fabrico?.pinClock(null))
        .catch(() => undefined);
      if (paused) await resumeIfPaused(page).catch(() => undefined);
      await context.close();
    }
  });
}
