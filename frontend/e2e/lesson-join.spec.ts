import { execSync } from 'node:child_process';
import { test, expect, type Page } from './support/mockTest';
import type { TutorialProbe } from '../src/chrome/tutorial/TutorialLayer';
import { BELTS_THAT_JOIN } from '../src/tutorial/lessons/beltsThatJoin';
import { YOUR_FIRST_LINE } from '../src/tutorial/lessons/yourFirstLine';
import { phrasePlain } from '../src/tutorial/phrase';
import type { Stage } from '../src/tutorial/types';
import { CELL, CMD, buildPacket, cameraOf, type Harness, type InjectBelt, type InjectNode, type InjectTileKind } from './support/wire';

/** The revision this run reads, for the MEASURE lines. */
const REV = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
import {
  CARD,
  EAST_TO_SOUTH,
  JOINER_ID,
  JOIN_SINK_IN,
  JOIN_STUB_ID,
  OLD_MACHINE,
  RING_CELL,
  SINK_ID,
  SINK_DEBUG,
  SOURCE_ID,
  SOURCE_TIMER,
  beltsThatJoinBoard,
  boot,
  boxOf,
  OUTSET,
  configByNode,
  joinStub,
  joinedBoard,
  pressRing,
  readProbe,
  ringAt,
  sentCount,
  startLesson,
} from './support/lessonMock';

// lesson-join.spec.ts - the Belts that join cases the real host can't be made to produce on demand. The
// lesson played from Start to Lesson done runs in the lesson walk; these force the odd boards instead: a
// late frame and a stale keyframe while the card loads, a join with no corner at the ring cell (with the
// Belt tool down, and through a Head handle drag with it armed), a piece that can't carry on, the stub
// deleted, the board already playing at step 2, and a press on the stub's last tile.
//
// The board arrives as the host builds it: a Source at (1,2), a four-tile stub running east to (5,2) with
// its Head free, and a Sink at (6,6) with its In facing north. The cell past the stub's end, (6,2), is the
// ring cell: the app rings it while the Belt tool is armed, and the join must turn a corner there. The
// mock packet writer ships that cell as the Corner the host derives from the seam with the stub, so the
// step finishes on the same tile kind the user sees drawn.
//
// The frame case reads the camera on every animation frame from the board's keyframe to the first frame
// the card reads Step 1 of 3, at 1024x768 with the Legend open, the window that leaves the board the
// least room. The App's own fit runs on that keyframe and the tutorial then frames the board at zoom 1,
// so any frame drawn with the prepared board at another zoom is counted and logged as MEASURE fit-jump.

/** The window the frame case runs at: with the Legend open it leaves the board the smallest free area. */
const FRAME_SIZE = { width: 1024, height: 768 } as const;
const TOLERANCE = 1;
const LEGEND = '#fab-legend-panel';
/** The free area's top, the dock line under the toolbar (`FREE_AREA_TOP_PX` in TutorialLayer.tsx). */
const FREE_TOP = 116;
const BAND = '#fab-refusal';
/** `CLIENT_REFUSAL_COPY.BeltEndTile`, mirrored because the band's copy module pulls in SVG assets the e2e runner can't load. */
const BELT_END_TILE_WORDS = "Start from the ring past the belt's end.";

/** The box the tutorial frames, in cells: the Source column to the ring column, the stub's row to the Sink's. */
const FRAME_BOX = { x: 1, y: 2, w: 6, h: 5 } as const;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function stageOf(stepId: string, stageId: string): Stage {
  const stage = BELTS_THAT_JOIN.steps.find((s) => s.id === stepId)?.stages.find((s) => s.id === stageId);
  if (stage === undefined) throw new Error(`lesson 2 has no stage ${stepId}/${stageId}`);
  return stage;
}

const words = (stepId: string, stageId: string): string => phrasePlain(stageOf(stepId, stageId).text);
const COACH_LINE = phrasePlain(stageOf('join-belt', 'belt-carry-on').coach?.BeltEndTile ?? []);

/** The host for lesson 2: the Source answers Timer and the Sink Debug, as the board file configures them. */
function joinHost(): ReturnType<typeof configByNode> {
  const host = configByNode();
  host.set(SOURCE_ID, SOURCE_TIMER);
  host.set(SINK_ID, SINK_DEBUG);
  return host;
}

let tick = 10;
/** A diff of the prepared board's generation, at the next tick. */
function diff(board: { nodes: InjectNode[]; belts: InjectBelt[] }, extra: { removed?: number[]; tick?: number } = {}): Buffer {
  tick = extra.tick ?? tick + 1;
  return buildPacket({ full: false, tick, generation: 1, swapFloor: 1, ...board, removed: extra.removed });
}

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
}

async function openLegend(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Legend' }).click();
  await expect(page.locator(LEGEND), 'the Legend is open').toBeVisible();
  await blur(page);
}

/** Poll until the probe names this step and stage. */
async function expectStage(page: Page, stepId: string, stageId: string, message: string): Promise<TutorialProbe> {
  await expect
    .poll(async () => {
      const p = await readProbe(page);
      return `${p.stepId}/${p.stageId}`;
    }, { message })
    .toBe(`${stepId}/${stageId}`);
  return readProbe(page);
}

/** Boot, then start lesson 2 on its prepared board, with `beforeBoard` run while the loading card is up. */
async function startJoin(page: Page, beforeBoard?: (h: Harness) => Promise<void>): Promise<Harness> {
  const host = joinHost();
  const h = await boot(page, host.opts);
  tick = 10;
  await startLesson(page, h, BELTS_THAT_JOIN, beforeBoard === undefined ? undefined : () => beforeBoard(h));
  return h;
}

/** Arm the Belt tool through its ring at belt-tool, and wait for the carry-on stage. */
async function armBelt(page: Page): Promise<void> {
  await pressRing(page, await ringAt(page, 'belt-tool'));
  await ringAt(page, 'belt-carry-on');
}

/** A world cell's square in window px, through the camera. */
async function cellRect(page: Page, cx: number, cy: number, w = 1, hh = 1): Promise<Rect> {
  const cam = await cameraOf(page);
  const size = CELL * cam.scale;
  return { x: cx * size + cam.x, y: cy * size + cam.y, width: w * size, height: hh * size };
}

/** The free area by `readFreeArea`'s rule, and the card's rect, from one evaluate. */
async function freeAndCard(page: Page): Promise<{ free: Rect; card: Rect | null }> {
  return page.evaluate(
    ([legendSel, freeTop]) => {
      const rect = (el: Element | null): DOMRect | null => {
        if (el === null) return null;
        const r = el.getBoundingClientRect();
        return r.width === 0 || r.height === 0 ? null : r;
      };
      const card = rect(document.querySelector('[data-fab-step-card]'));
      const legend = rect(document.querySelector(legendSel));
      const dock = document.querySelector('[data-fab-left-dock]');
      const left = dock === null ? 0 : dock.getBoundingClientRect().right;
      const right = window.innerWidth - 24 - (Math.min(420, 0.33 * window.innerWidth) + 2 * 22 + 8);
      const bottom = Math.min(card === null ? window.innerHeight : card.y, legend === null ? window.innerHeight : legend.y);
      return {
        free: { x: left, y: freeTop, width: right - left, height: bottom - freeTop },
        card: card === null ? null : { x: card.x, y: card.y, width: card.width, height: card.height },
      };
    },
    [LEGEND, FREE_TOP] as const,
  );
}

function within(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x - TOLERANCE &&
    inner.y >= outer.y - TOLERANCE &&
    inner.x + inner.width <= outer.x + outer.width + TOLERANCE &&
    inner.y + inner.height <= outer.y + outer.height + TOLERANCE
  );
}

function meets(a: Rect, b: Rect): boolean {
  return Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
}

const fmt = (r: Rect | null): string => (r === null ? 'none' : [r.x, r.y, r.width, r.height].map((v) => v.toFixed(1)).join(','));

/** The kind the app's scene holds for the belt tile on this cell, or null with none. */
async function sceneKindAt(page: Page, cx: number, cy: number): Promise<unknown> {
  return page.evaluate(
    ([x, y]) => {
      const scene = (window as unknown as { __fabrico: { scene(): { belts: { tiles: { cell_x: number; cell_y: number; kind: unknown }[] }[] } } }).__fabrico.scene();
      for (const b of scene.belts) {
        const t = b.tiles.find((tile) => tile.cell_x === x && tile.cell_y === y);
        if (t !== undefined) return t.kind;
      }
      return null;
    },
    [cx, cy] as const,
  );
}

/** Keep every sentence the band shows from now on, in the page, so a band that clears before the read is still seen. */
async function recordBand(page: Page): Promise<void> {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`${sel} is not mounted`);
    const w = window as unknown as { __bandSentences: string[] };
    w.__bandSentences = [];
    new MutationObserver(() => {
      const text = el.textContent?.trim() ?? '';
      if (text !== '' && w.__bandSentences.at(-1) !== text) w.__bandSentences.push(text);
    }).observe(el, { characterData: true, childList: true, subtree: true });
  }, BAND);
}

/** A ring around a toolbar control, less its outset, against that control's box. */
async function expectRingOnUndo(page: Page, what: string): Promise<void> {
  const undo = await boxOf(page.locator('header button[aria-label="Undo"]'), 'the toolbar Undo');
  await expect
    .poll(async () => {
      const ring = (await readProbe(page)).hint;
      if (ring === null) return Number.POSITIVE_INFINITY;
      return Math.max(
        Math.abs(ring.x + OUTSET - undo.x),
        Math.abs(ring.y + OUTSET - undo.y),
        Math.abs(ring.width - 2 * OUTSET - undo.width),
        Math.abs(ring.height - 2 * OUTSET - undo.height),
      );
    }, { message: what })
    .toBeLessThanOrEqual(TOLERANCE);
}

/** The card's instruction, as the page sets it. */
async function cardWords(page: Page): Promise<string> {
  return (await page.locator(`${CARD} [data-fab-step-text]`).textContent()) ?? '';
}

/**
 * A joined board whose ring cell ships a Straight: the piece leaves the ring cell east, runs down a
 * column one cell over, and comes back west onto the Sink's doorstep, so its turns land elsewhere.
 */
function detourBoard(): { nodes: InjectNode[]; belts: InjectBelt[] } {
  const { nodes } = beltsThatJoinBoard();
  const corner = (from: number, to: number): InjectTileKind => ({ Corner: { from, to } });
  const joiner: InjectBelt = {
    id: JOINER_ID,
    tiles: [[6, 2], [7, 2], [7, 3], [7, 4], [7, 5], [6, 5]],
    kinds: [{ Straight: { axis: 0 } }, corner(1, 2), undefined, undefined, corner(2, 3), corner(3, 2)],
    docks: [
      { end: 'Tail', node: JOIN_STUB_ID, port: 0 },
      { end: 'Head', node: SINK_ID, port: JOIN_SINK_IN.index },
    ],
  };
  return { nodes, belts: [joinStub(JOINER_ID), joiner] };
}

/**
 * The stub itself carried on by its Head handle and docked into the Sink's In: one belt from the
 * Source. With `cornerAtRing` it runs on through the ring cell and turns down there; otherwise it turns
 * up on the stub's old last tile, runs over and comes down through the ring cell straight.
 */
function extendedBoard(cornerAtRing: boolean): { nodes: InjectNode[]; belts: InjectBelt[] } {
  const { nodes } = beltsThatJoinBoard();
  const corner = (from: number, to: number): InjectTileKind => ({ Corner: { from, to } });
  const stub: InjectBelt = cornerAtRing
    ? {
        id: JOIN_STUB_ID,
        tiles: [[2, 2], [3, 2], [4, 2], [5, 2], [6, 2], [6, 3], [6, 4], [6, 5]],
        kinds: [undefined, undefined, undefined, undefined, EAST_TO_SOUTH],
        docks: [],
      }
    : {
        id: JOIN_STUB_ID,
        tiles: [[2, 2], [3, 2], [4, 2], [5, 2], [5, 1], [6, 1], [6, 2], [6, 3], [6, 4], [6, 5]],
        kinds: [undefined, undefined, undefined, corner(1, 0), corner(0, 1), corner(1, 2), { Straight: { axis: 1 } }],
        docks: [],
      };
  stub.docks = [
    { end: 'Tail', node: SOURCE_ID, port: 0 },
    { end: 'Head', node: SINK_ID, port: JOIN_SINK_IN.index },
  ];
  return { nodes, belts: [stub] };
}

test.describe('Belts that join on the mock host', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('loading, a late frame: a demo board past the floor and a stale keyframe leave the loading card up, and the declared board starts the lesson', async ({ page }) => {
    const card = page.locator(CARD);
    await startJoin(page, async (h) => {
      const holds = async (what: string): Promise<void> => {
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
        await page.waitForTimeout(150);
        await expect(card, `${what}: the loading line stays`).toContainText("Loading the lesson's board.");
        await expect(card, `${what}: no step counter`).not.toContainText(/Step \d/);
        expect((await readProbe(page)).card, `${what}: the lesson is still starting`).toBe('starting');
      };
      // The demo board past the floor: the right floor, not the lesson's machines.
      const demoSink: InjectNode = { id: 8, kind: 7, cell_x: 6, cell_y: 9 };
      h.inject(buildPacket({ full: true, tick: 4, generation: 1, swapFloor: 1, nodes: [OLD_MACHINE, demoSink] }));
      await holds('a demo board past the floor');
      // A stale keyframe: the lesson's machines, from below the floor at send.
      h.inject(buildPacket({ full: true, tick: 2, generation: 0, swapFloor: 0, ...beltsThatJoinBoard() }));
      await holds('a stale keyframe of the lesson board');
    });
    await expectStage(page, 'join-belt', 'belt-tool', 'the declared board started step 1');
  });

  test('error, joined with no corner at the ring cell: the no-corner stage rings Undo and step 1 stays open, with the Belt tool down', async ({ page }) => {
    const h = await startJoin(page);
    h.inject(diff(detourBoard()));
    await expect.poll(() => sceneKindAt(page, RING_CELL[0], RING_CELL[1]), { message: 'the ring cell ships a Straight' }).toEqual({ Straight: { axis: 0 } });
    const probe = await expectStage(page, 'join-belt', 'belt-no-corner', 'a join with no corner on the ring cell shows the no-corner stage');
    expect(probe.bound.belt, 'no belt is bound').toBeUndefined();
    expect(await cardWords(page)).toBe(words('join-belt', 'belt-no-corner'));
    await expectRingOnUndo(page, 'the no-corner ring sits on the toolbar Undo');
    await page.waitForTimeout(300);
    expect((await readProbe(page)).stepId, 'step 1 stays open').toBe('join-belt');
  });

  test("error, a piece that ends where it can't carry on: the can't-carry-on stage shows lesson 2's words", async ({ page }) => {
    const h = await startJoin(page);
    await armBelt(page);
    // From the ring cell down over the Sink input's doorstep, then turned away east.
    const { nodes } = beltsThatJoinBoard();
    const stuck: InjectBelt = {
      id: JOINER_ID,
      tiles: [[6, 2], [6, 3], [6, 4], [6, 5], [7, 5]],
      kinds: [EAST_TO_SOUTH, undefined, undefined, { Corner: { from: 2, to: 1 } }],
      docks: [{ end: 'Tail', node: JOIN_STUB_ID, port: 0 }],
    };
    h.inject(diff({ nodes, belts: [joinStub(JOINER_ID), stuck] }));
    await expectStage(page, 'join-belt', 'belt-undo', "a piece over the doorstep shows the can't-carry-on stage");
    await page.waitForTimeout(300);
    const probe = await readProbe(page);
    expect(probe.stageId, 'the stage held').toBe('belt-undo');
    expect(probe.hint, 'the stage rings nothing').toBeNull();
    const shown = await cardWords(page);
    expect(shown).toBe(words('join-belt', 'belt-undo'));
    expect(shown, 'not the shipped words').not.toContain("until it's gone");
  });

  test('partial, a Head handle drag through the ring cell: a Straight there shows the no-corner stage, a Corner there finishes step 1', async ({ page }) => {
    const h = await startJoin(page);
    await armBelt(page);
    h.inject(diff(extendedBoard(false)));
    await expectStage(page, 'join-belt', 'belt-no-corner', 'the turn on the stub\'s old last tile, with a Straight at the ring cell, shows the no-corner stage');
    await expectRingOnUndo(page, 'the no-corner ring sits on the toolbar Undo');
    h.inject(diff(extendedBoard(true)));
    await expect.poll(() => sceneKindAt(page, RING_CELL[0], RING_CELL[1]), { message: 'the ring cell ships the Corner' }).toEqual({ Corner: { from: 1, to: 2 } });
    const probe = await expectStage(page, 'press-play', 'board-running', 'the extended belt with a Corner at the ring cell finished step 1');
    expect(probe.bound.belt, 'the extended stub is the bound belt').toBe(JOIN_STUB_ID);
  });

  test('partial, the stub deleted: the plain draw stage shows with lesson 1\'s sentence', async ({ page }) => {
    const h = await startJoin(page);
    await armBelt(page);
    const { nodes } = beltsThatJoinBoard();
    h.inject(diff({ nodes, belts: [] }, { removed: [JOIN_STUB_ID] }));
    await expectStage(page, 'join-belt', 'belt-draw', 'with the stub gone and the Belt tool armed the plain draw stage shows');
    // The probe holds a ring only once the ring has moved for the stage, so poll for both ends.
    await expect
      .poll(async () => {
        const p = await readProbe(page);
        return `${p.hint?.shape ?? 'none'}/${p.hintTo?.shape ?? 'none'}`;
      }, { message: "the drag starts on the Source Out and ends on the Sink's In" })
      .toBe('square/circle');
    const lessonOne = YOUR_FIRST_LINE.steps.find((st) => st.id === 'draw-belt')?.stages.find((st) => st.id === 'belt-draw');
    expect(await cardWords(page)).toBe(phrasePlain(lessonOne?.text ?? []));
    expect(words('join-belt', 'belt-draw'), "lesson 2's draw stage holds lesson 1's sentence").toBe(phrasePlain(lessonOne?.text ?? []));
  });

  test('partial, the board already playing: step 2 finishes at once and the card says why', async ({ page }) => {
    const h = await startJoin(page);
    await expect(page.locator('header button[aria-label="Pause"]'), 'the board is playing').toBeVisible();
    h.inject(diff(joinedBoard()));
    await expectStage(page, 'press-play', 'board-running', 'the join finished step 1 on a playing board');
    h.inject(diff(joinedBoard(EAST_TO_SOUTH, [5])));
    const probe = await expectStage(page, 'watch', 'watch', 'the playing board finished step 2 at once');
    expect(probe.noteKind, 'the note says the board was already running').toBe('alreadyRunning');
    await expect(page.locator(CARD)).toContainText('The board was already running, so step 2 is done.');
    expect(h.controls, 'the lesson sent no Play').not.toContain('resume');
  });

  test("error, a Belt press on the stub's last tile: the band's sentence and lesson 2's coaching line, nothing sent, the stage held", async ({ page }) => {
    const h = await startJoin(page);
    await armBelt(page);
    await recordBand(page);
    const drawsBefore = sentCount(h, CMD.DrawBelt);
    const docksBefore = sentCount(h, CMD.Dock);
    const last = await cellRect(page, 5, 2);
    const at = { x: last.x + last.width / 2 + 4, y: last.y + last.height / 2 - 3 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __bandSentences: string[] }).__bandSentences[0] ?? ''), { message: "the band showed the BeltEndTile sentence" })
      .toBe(BELT_END_TILE_WORDS);
    await expect(page.locator(`${CARD} [data-fab-step-note="refusal"]`), "the card's note slot holds the coaching line").toHaveText(COACH_LINE);
    expect(COACH_LINE, 'the coaching line is not the band sentence').not.toBe(BELT_END_TILE_WORDS);
    await page.waitForTimeout(300);
    expect(sentCount(h, CMD.DrawBelt), 'no DrawBelt sent').toBe(drawsBefore);
    expect(sentCount(h, CMD.Dock), 'no Dock sent').toBe(docksBefore);
    const probe = await readProbe(page);
    expect(`${probe.stepId}/${probe.stageId}`, 'the step and stage held').toBe('join-belt/belt-carry-on');
    expect(probe.noteKind).toBe('refusal');
  });

  test('frames the prepared board at zoom 1 inside the free area within two frames of Step 1 of 3, at 1024x768 legend=open', async ({ page }) => {
    await page.setViewportSize(FRAME_SIZE);
    const host = joinHost();
    const h = await boot(page, host.opts);
    tick = 10;
    await openLegend(page);
    await startLesson(page, h, BELTS_THAT_JOIN, async () => {
      // Read the camera on every frame from here to two frames past the first that reads Step 1 of 3.
      await page.evaluate(() => {
        type Hook = { camera(): { scale: number }; scene(): { nodes: { kind: number; cells: [number, number][] }[] } };
        const w = window as unknown as { __fabrico: Hook; __joinFrames: Array<{ scale: number; prepared: boolean; step1: boolean }> };
        w.__joinFrames = [];
        let after = -1;
        const read = (): void => {
          const scene = w.__fabrico.scene();
          const prepared =
            scene.nodes.some((n) => n.kind === 0 && n.cells.some((c) => c[0] === 1 && c[1] === 2)) &&
            scene.nodes.some((n) => n.kind === 7 && n.cells.some((c) => c[0] === 6 && c[1] === 6));
          const text = document.querySelector('[data-fab-step-card]')?.textContent ?? '';
          const step1 = text.includes('Step 1 of 3');
          w.__joinFrames.push({ scale: w.__fabrico.camera().scale, prepared, step1 });
          if (step1 && after < 0) after = 0;
          if (after >= 0) after += 1;
          if (after <= 3 && w.__joinFrames.length < 2000) requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      });
    });

    type Frame = { scale: number; prepared: boolean; step1: boolean };
    const readFrames = (): Promise<Frame[]> => page.evaluate(() => (window as unknown as { __joinFrames: Frame[] }).__joinFrames);
    // The reader stops three frames past the first that reads Step 1 of 3.
    await expect
      .poll(async () => {
        const f = await readFrames();
        const at = f.findIndex((x) => x.step1);
        return at >= 0 && f.length >= at + 3;
      }, { message: 'the frame reader saw Step 1 of 3 and two frames after it' })
      .toBe(true);
    const frames = await readFrames();
    const first = frames.findIndex((f) => f.step1);
    const atFit = frames.slice(0, first + 1).filter((f) => f.prepared && Math.abs(f.scale - 1) > 0.01).length;
    console.log(`MEASURE fit-jump size=1024x768 legend=open frames_at_fit=${atFit} rev=${REV} scales=${frames.map((f) => `${f.prepared ? '' : '-'}${f.scale.toFixed(2)}${f.step1 ? '*' : ''}`).join(',')}`);
    const twoOn = frames[first + 2];
    expect(twoOn.scale, `two frames after Step 1 of 3 the camera reads zoom 1 (read ${twoOn.scale.toFixed(3)})`).toBeCloseTo(1, 2);

    const cam = await cameraOf(page);
    expect(cam.scale, `the camera reads zoom 1 (read ${cam.scale.toFixed(3)})`).toBeCloseTo(1, 2);
    const box = await cellRect(page, FRAME_BOX.x, FRAME_BOX.y, FRAME_BOX.w, FRAME_BOX.h);
    const { free, card } = await freeAndCard(page);
    console.log(`MEASURE frame size=1024x768 legend=open scale=${cam.scale.toFixed(3)} box=${fmt(box)} free=${fmt(free)} card=${fmt(card)}`);
    expect(within(box, free), `the box ${fmt(box)} lies inside the free area ${fmt(free)}`).toBe(true);
    expect(card, 'the card is up').not.toBeNull();
    expect(meets(box, card as Rect), `the box ${fmt(box)} is clear of the card ${fmt(card)}`).toBe(false);
  });
});

