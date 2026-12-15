import { test, expect, type Page } from './support/mockTest';
import AxeBuilder from '@axe-core/playwright';
import {
  buildPacket,
  mockRenderSocket,
  waitForChrome,
  type Harness,
  type PacketOpts,
} from './support/wire';
import { BELTS_THAT_JOIN } from '../src/tutorial/lessons/beltsThatJoin';
import { cameraOf, CELL } from './support/wire';
import {
  CARD,
  REQUEST_STAGE,
  SINK_DEBUG,
  SINK_ID,
  SOURCE_ID,
  SOURCE_TIMER,
  configByNode,
  pressRing,
  REQUEST_URL,
  boot,
  buildBoard,
  injectRefusal,
  readProbe,
  ringAt,
  selectRoute,
  startFactoryLesson,
  startLesson,
  toAnswerStep,
  toTypeCode,
} from './support/lessonMock';

// a11y.spec.ts (TEST-04, Phase 13-04) — an axe accessibility audit of the React
// chrome ONLY.
//
// Scope is deliberate and narrow: the interactive React chrome (the Toolbar
// <header> and the Palette <aside>), with the Pixi <canvas> excluded. We never
// run axe over the canvas (it is a single opaque WebGL surface — axe has nothing
// meaningful to assert there) and we never pixel/screenshot-diff (out of scope).
test('React chrome passes axe with zero violations (canvas excluded)', async ({
  page,
}) => {
  await page.goto('/');
  // Chrome mounts only once the app is `ready`; the palette entry is the signal.
  await page.getByRole('button', { name: /Source/ }).waitFor();

  const results = await new AxeBuilder({ page })
    .include('header') // Toolbar
    .include('aside') // Palette
    .exclude('canvas') // never audit the Pixi surface
    // NOTE: 32-01 SHELL-01/05 gave the Toolbar tick its FINAL treatment - a passive
    // --fab-ink readout at the base size (16px normal text at DPR 1), no longer the
    // build accent. The raised locked ink (#b0bacb, 5.16:1 on the panel fill) passes
    // WCAG AA normal at that size, so the tick is audited here as ordinary text with
    // NO exclusion. The whole chrome (header + aside) passes with ZERO violations.
    .analyze();

  expect(results.violations).toEqual([]);
});

// The lesson chrome (phase 103, HINT-04): the step card and the Lessons panel, with every control the phase
// added on screen at once. Show me, the refusal note, the list and both reset buttons are each asserted
// visible first, so the scan can't pass over a scope with nothing new in it.
test('the lesson card and the Lessons list pass axe with Show me, a refusal note and the reset question showing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const h = await boot(page);
  await startLesson(page, h);
  await ringAt(page, 'source-tool');
  await page.getByRole('button', { name: 'Place Source', exact: true }).click();
  await ringAt(page, 'source-floor');

  // Middle-drag the board right until the floor ring leaves the free area, so the off-screen row shows.
  for (let i = 0; i < 6 && !(await readProbe(page)).offScreen; i++) {
    await page.mouse.move(420, 320);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(620, 320, { steps: 5 });
    await page.mouse.move(820, 320, { steps: 5 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(100);
  }
  await expect.poll(async () => (await readProbe(page)).offScreen, { message: 'the ring is out of view' }).toBe(true);

  injectRefusal(h, 'InvalidDock');
  await expect.poll(async () => (await readProbe(page)).noteKind, { message: 'the refusal note shows' }).toBe('refusal');

  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page.locator('#fab-help-panel').getByRole('button', { name: 'Lessons', exact: true }).click();
  const panel = page.locator('#fab-lessons-panel');
  await panel.getByRole('button', { name: 'Reset progress', exact: true }).click();

  const card = page.locator(CARD);
  // Found by place, not by name, so a Show me that lost its name still counts as on screen and axe reports it.
  await expect(card.locator('[data-fab-offscreen-row] button'), 'Show me shows').toBeVisible();
  await expect(card.locator('[data-fab-step-note="refusal"]'), 'the refusal note shows').toBeVisible();
  await expect(panel, 'the Lessons list shows').toBeVisible();
  await expect(panel.getByRole('button', { name: 'Keep progress', exact: true }), 'Keep progress shows').toBeVisible();
  await expect(panel.getByRole('button', { name: 'Clear progress', exact: true }), 'Clear progress shows').toBeVisible();

  expect(await axeLessonScope(page, 'show-me-refusal-reset')).toEqual([]);
});

/**
 * 103's scope: the step card and the Lessons list, canvas excluded. Logs what it covered and every violation.
 *
 * The card body passes the pointer through (`pointer-events: none`), and axe finds a text's background by
 * hit-testing the point under it, which skips such elements. So without help axe sees only the canvas under
 * the card's text and files every card colour-contrast check as incomplete, never as a pass or a violation.
 * The hint layer, a transparent full-window box over the card, reads to axe as covering it too. For the scan
 * only, a style tag lets the card take hit tests and takes the hint layer out; the clearance spec holds that
 * no ring meets the card. The scan then has to have graded some text for contrast (and `mustGrade`, a
 * target axe names, when given), so a card the check can't see fails here.
 */
const SCAN_STYLE = '[data-fab-step-card], [data-fab-step-card] * { pointer-events: auto !important; } [data-fab-hint-layer] { display: none !important; }';

async function axeLessonScope(page: Page, label: string, mustGrade?: string): Promise<string[]> {
  const style = await page.addStyleTag({ content: SCAN_STYLE });
  const results = await (async () => {
    try {
      return await new AxeBuilder({ page }).include('[data-fab-step-card]').include('#fab-lessons-panel').exclude('canvas').analyze();
    } finally {
      await style.evaluate((el) => (el as Element).remove());
    }
  })();
  const nodes = results.passes.reduce((n, rule) => n + rule.nodes.length, 0);
  const graded = [...results.passes, ...results.violations]
    .filter((r) => r.id === 'color-contrast')
    .flatMap((r) => r.nodes);
  const unsure = results.incomplete.filter((r) => r.id === 'color-contrast').flatMap((r) => r.nodes);
  console.log(
    `AXE-SCOPE ${label} include=[data-fab-step-card],#fab-lessons-panel exclude=canvas rules-passed=${results.passes.length} nodes-passed=${nodes} violations=${results.violations.length} contrast-graded=${graded.length} contrast-incomplete=${unsure.length}`,
  );
  for (const n of unsure) console.log(`AXE ${label} color-contrast incomplete ${n.target.join(' ')}: ${n.any.map((a) => a.message).join('; ')}`);
  for (const v of results.violations) {
    console.log(`AXE ${label} ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
  }
  expect(graded.length, `${label}: axe graded some of the scope's text for colour contrast`).toBeGreaterThan(0);
  if (mustGrade !== undefined) {
    expect(graded.map((n) => n.target.join(' ')), `${label}: axe graded ${mustGrade} for colour contrast`).toContain(mustGrade);
  }
  return results.violations.map((v) => v.id);
}

async function openLessonsList(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page.locator('#fab-help-panel').getByRole('button', { name: 'Lessons', exact: true }).click();
  await expect(page.locator('#fab-lessons-panel'), 'the Lessons list shows').toBeVisible();
}

// Lesson 4's code stage puts code fragments in the card (spans marked data-fab-code) with the Factory
// panel open beside it. Both are asserted on screen first, so the scan can't pass over a card without them.
// The Lessons list opens in the inspector's corner and would close the Factory panel, so this run leaves
// it shut and the list half of the scope matches nothing; the Legend run below covers the list.
test("the lesson card passes axe on lesson 4's code stage, with the Factory panel open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { h, host } = await startFactoryLesson(page);
  await buildBoard(page, h, host);
  await toTypeCode(page);
  expect((await readProbe(page)).stageId, 'on the code stage').toBe('type-code');
  const card = page.locator(CARD);
  await expect(card.locator('[data-fab-code]').first(), 'a code fragment shows in the card').toBeVisible();
  expect(await card.locator('[data-fab-code]').count(), 'the code stage names two fragments').toBeGreaterThanOrEqual(2);
  await expect(page.locator('aside[aria-labelledby="fab-config-heading"]'), 'the Factory panel is open').toBeVisible();
  expect(await axeLessonScope(page, 'lesson-4-type-code')).toEqual([]);
});

// Lesson 5's send stage puts the request line in the card, a box in the POST URL field's colours, with
// the Route's panel open beside it. The line is asserted on screen with the default URL first, so the
// scan can't pass over a card without it. As on lesson 4's run, the Lessons list half matches nothing.
test("the lesson card passes axe with lesson 5's send-request stage and its request line showing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await toAnswerStep(page);
  await selectRoute(page);
  await ringAt(page, REQUEST_STAGE.sendRequest);
  expect((await readProbe(page)).stageId, 'on the send stage').toBe(REQUEST_STAGE.sendRequest);
  const line = page.locator(`${CARD} [data-fab-request-line]`);
  await expect(line, 'the request line shows').toBeVisible();
  await expect(line, 'the request line holds the default URL').toContainText(REQUEST_URL);
  await expect(page.locator('aside[aria-labelledby="fab-config-heading"]'), "the Route's panel is open").toBeVisible();
  expect(await axeLessonScope(page, 'lesson-5-send-request', 'code')).toEqual([]);
});

// Lesson 2's carry-on stage with its coaching line in the note slot, raised the way a user raises it: a
// Belt press on the stub's last tile, which the app refuses as BeltEndTile. As on lesson 4's run, the
// Lessons list half matches nothing.
test("the lesson card passes axe with lesson 2's carry-on stage and its coaching line showing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const host = configByNode();
  host.set(SOURCE_ID, SOURCE_TIMER);
  host.set(SINK_ID, SINK_DEBUG);
  const h = await boot(page, host.opts);
  await startLesson(page, h, BELTS_THAT_JOIN);
  await pressRing(page, await ringAt(page, 'belt-tool'));
  await ringAt(page, 'belt-carry-on');
  const cam = await cameraOf(page);
  const px = CELL * cam.scale;
  await page.mouse.move(5.5 * px + cam.x + 4, 2.5 * px + cam.y - 3);
  await page.mouse.down();
  await page.mouse.up();
  const note = page.locator(`${CARD} [data-fab-step-note="refusal"]`);
  await expect(note, 'the coaching line shows').toContainText("The ring is one cell past the Belt's last tile.");
  expect((await readProbe(page)).stageId, 'on the carry-on stage').toBe('belt-carry-on');
  expect(await axeLessonScope(page, 'lesson-2-carry-on-coach')).toEqual([]);
});

// The step card paints over an open Legend at the window's bottom (plan 104-06); axe reads the card there.
test('the lesson card and the Lessons list pass axe with the Legend open under the card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const h = await boot(page);
  await page.getByRole('button', { name: 'Legend' }).click();
  const legend = page.locator('#fab-legend-panel');
  await expect(legend, 'the Legend is open').toBeVisible();
  await startLesson(page, h);
  await ringAt(page, 'source-tool');
  await openLessonsList(page);
  const [cardBox, legendBox] = await Promise.all([page.locator(CARD).boundingBox(), legend.boundingBox()]);
  expect(cardBox, 'the card shows').not.toBeNull();
  expect(legendBox, 'the Legend still shows').not.toBeNull();
  expect(cardBox!.y + cardBox!.height, 'the card ends inside the Legend, so it sits over it').toBeGreaterThan(legendBox!.y);
  expect(await axeLessonScope(page, 'legend-open')).toEqual([]);
});

// ---------------------------------------------------------------------------
// SAFE-02 reduced motion (53-09)
// ---------------------------------------------------------------------------
//
// This file was the natural home for it, but note for the record: the coverage
// below is NEW, not an extension. `53-VALIDATION.md` row 18 originally recorded
// this as "exists (a11y.spec.ts) - extend"; verified first-hand before writing,
// `grep -rn "reduced motion\|reduced-motion" e2e/` returned NOTHING and the axe
// audit above carries no motion assertion of any kind. Row 18 was corrected to
// CREATE.
//
// The claim: the SHIPPED board freezes under prefers-reduced-motion. Asserted
// with an anti-vacuity control - the same board demonstrably KEEPS MOVING with
// the preference off - because a freeze assertion on a clock that never ran
// would pass for the wrong reason.
//
// The test writes to neither `reducedMotion.ts` nor the shipped App effect; this
// is coverage only.

/**
 * The MOTION-01 frame index the shipped board pins to under reduce:
 * `REDUCED_MOTION_FRAME` is `SIM_TICKS_PER_FRAME * 3` = 18 sim ticks, and
 * `quantizedFrame(18)` is `18 / 6` = frame 3 (the fault-alarm envelope's peak).
 * Re-derived here as a literal so a change to either constant fails HERE, loudly,
 * rather than being silently agreed with.
 */
const PINNED_FRAME = 3;

/**
 * A belt long enough to give the shipped board a marching tread. Straight
 * orthogonal run, which is the only shape the fixture builder encodes.
 */
// Annotated rather than `as const`. The literal is only ever READ, and `as const` made
// every tile a readonly tuple that `buildPacket(opts: PacketOpts)` refuses - two errors
// the moment `e2e/` entered `tsconfig.json`'s include. The annotation is the stronger
// read anyway: the fixture is now checked AGAINST the injector's contract at its
// declaration instead of at its two call sites.
const FIXTURE_PACKET_OPTS: PacketOpts = {
  tick: 5,
  belts: [{ id: 1, tiles: [[9, 2], [10, 2], [11, 2], [12, 2], [13, 2], [14, 2], [15, 2]] }],
};

/**
 * Sample the render loop's EFFECTIVE frame index once per animation frame for
 * `ms`, in-page. Sampling on rAF rather than sleeping-then-reading is what makes
 * "frozen" mean frozen for the whole interval instead of at two lucky instants.
 */
async function sampleFrames(page: Page, ms: number): Promise<number[]> {
  return page.evaluate(async (duration) => {
    const out: number[] = [];
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const step = (): void => {
        const hook = window.__fabrico;
        if (!hook) {
          resolve();
          return;
        }
        out.push(hook.frame());
        if (performance.now() - started >= duration) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    return out;
  }, ms);
}

/** Boot the board with a belt on it, through the mocked render socket. */
async function bootBoard(page: Page, h: Harness): Promise<void> {
  await page.goto('/');
  await waitForChrome(page);
  await h.connected;
  // Re-injected inside the poll: a navigation opens a NEW socket, and a packet
  // pushed at the previous route would be dropped silently rather than loudly.
  await expect
    .poll(
      async () => {
        h.inject(buildPacket(FIXTURE_PACKET_OPTS));
        return page.evaluate(() => window.__fabrico?.scene().belts.length ?? 0);
      },
      { message: 'the fixture belt landed on the board' },
    )
    .toBe(1);
}

/**
 * Sample the frame index while a REAL rising tick stream is fed to the page.
 *
 * A board holding one static packet is frozen whether or not anything pinned it:
 * the render loop seeds from the first packet, then either snaps to
 * `scene.tick - LAG_TICKS` or crawls toward it, so with a fixed `scene.tick` it
 * parks and stays parked. Streaming ticks while sampling is what makes "frozen"
 * mean "had somewhere to go and did not move", and it is also what lets the
 * control leg show the same board genuinely advancing.
 */
async function sampleFramesWhileStreaming(
  page: Page,
  h: Harness,
  ms: number,
  startTick = 200,
): Promise<number[]> {
  const stepMs = 25;
  const stream = (async () => {
    for (let i = 0; i * stepMs < ms + 100; i++) {
      h.inject(buildPacket({ ...FIXTURE_PACKET_OPTS, tick: startTick + i * 4 }));
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
  })();
  const [frames] = await Promise.all([sampleFrames(page, ms), stream]);
  return frames;
}

test.describe('SAFE-02 reduced motion is honoured by the shipped board', () => {
  test('the board freezes on the representative frame, and demonstrably moves without the preference', async ({
    page,
  }) => {
    const h = await mockRenderSocket(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await bootBoard(page, h);

    const frozen = await sampleFramesWhileStreaming(page, h, 700);
    expect(frozen.length, 'the render loop ran while we sampled').toBeGreaterThan(5);
    expect(
      [...new Set(frozen)],
      'every sampled frame is the ONE pinned representative frame, through a rising tick stream',
    ).toEqual([PINNED_FRAME]);

    // ANTI-VACUITY CONTROL. A frozen reading proves nothing unless the SAME board,
    // the same fixture and the same tick stream are shown to move with the
    // preference off. The board is re-booted rather than toggled in place: verified
    // first-hand in this Chromium, `page.emulateMedia` updates `matches` but does
    // NOT dispatch `change` to an already-registered MediaQueryList, so the shipped
    // effect (which listens for `change`) only re-reads the preference on mount.
    // Emulating and then navigating fresh is therefore the honest way to flip it.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await bootBoard(page, h);
    const live = await sampleFramesWhileStreaming(page, h, 700, 900);
    expect(
      new Set(live).size,
      'with the preference off, the same board advances through several frames',
    ).toBeGreaterThan(1);
  });
});
