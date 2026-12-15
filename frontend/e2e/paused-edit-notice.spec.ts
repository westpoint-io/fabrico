import { test, expect } from './support/mockTest';
import {
  CMD,
  buildPacket,
  expectExactlyOneFrame,
  mockRenderSocket,
  screenCellCentre,
  waitForChrome,
  type InjectNode,
} from './support/wire';

// paused-edit-notice.spec.ts (quick/260825-iae) - the proof that a paused board
// SAYS its edits are held.
//
// The defect this pins: `SimLoop::step` calls `acquire_input()` only in the
// `RunState::Playing` arm and the gesture channel is unbounded, so an edit issued
// while paused is enqueued and applied on resume - correct, and completely silent.
// A user placing a machine on a paused board sees nothing happen and concludes
// placement is broken (confirmed live 2026-08-25).
//
// The host is CORRECT and is FROZEN. Only the silence is fixed, and only in the
// client-originated STATUS_COPY tier - never in RefusalMessage.tsx, whose closed
// 17-tag host union is the only thing allowed to state a CAUSE (T-64-06-01). The
// pause state is a fact the CLIENT knows about itself, not a host verdict.
//
// What stays here: a paused Place sets the notice; Undo and Redo hold behind a queued
// edit until a later tick lands; and a board swap ends that hold only on its own
// keyframe (New, a restructure with no swap asked for, a lag resync). A playing edit
// that set the notice would also hold Undo, which the undo specs press right after an
// edit on a playing board. The header row staying still while the notice shows is
// toolbar-stability.spec.ts's PAUSE-TOOLBAR test.
//
// THE SAFE-01 WATCHDOG CANNOT CONTAMINATE ANY READING HERE. Its `arm()` no-ops until
// its first `onPacket()` (statusWatchdog.ts `started`), and every arm is gated on
// `isPlaying()`, so once a case has paused nothing can write `Disconnected` over the
// readings it takes.

/**
 * The ONE spelling of the notice in this spec. It is a single module const rather
 * than a string typed at each assertion so the spec and `STATUS_COPY.editsQueued`
 * cannot drift apart through two independently hand-edited literals.
 */
const NOTICE = 'Paused - edits queued until Play';

/** The one machine the lag-resync keyframe carries, so its arrival shows on the scene. */
const MACHINE: InjectNode = { id: 1, kind: 0, cell_x: 12, cell_y: 8 };

/**
 * The status readout, pinned to the FIRST `header [role="status"]`.
 *
 * Toolbar.tsx:443 renders the SAVE-05 `Unsaved` badge as a SECOND `role="status"`
 * in the same header, so an unqualified `getByRole('status')` is a strict-mode
 * violation the moment the board reads dirty. DOM order puts StatusReadout first,
 * and the readout is always mounted (idle renders an empty live region), so `.first()`
 * is stable in both states.
 *
 * MEASURED, against the plan's expectation: a client-side Place does NOT dirty the
 * board. The badge tracks the HOST's echo, so it doesn't appear here. The pin is kept
 * anyway: it costs nothing and it is correct in a real session, where the host's echo
 * does arrive.
 */
function readoutOf(page: import('@playwright/test').Page) {
  return page.locator('header [role="status"]').first();
}

test.describe('a paused board says its edits are queued', () => {
  test('PAUSED: a Place that really went on the wire sets the notice', async ({ page }) => {
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;

    const readout = readoutOf(page);
    await expect(readout, 'the readout starts empty (idle renders no text)').toHaveText('');

    // The sim boots Playing (SIM_BOOTS_PLAYING), so the toolbar shows Pause.
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();

    // Arm-then-click (IX-01): arming emits nothing; the cell click commits one Place.
    const item = page.getByRole('button', { name: /Source/ });
    await item.click();
    await expect(item).toHaveAttribute('aria-pressed', 'true');

    const drop = await screenCellCentre(page, 12, 8);
    await page.mouse.move(drop.x, drop.y);
    await page.mouse.down();
    await page.mouse.up();

    // The notice is a claim that an edit was QUEUED, so prove the edit was really
    // handed to the transport before asserting anything about the claim.
    await expectExactlyOneFrame(page, h, CMD.Place);

    await expect(readout, 'a queued edit on a paused board is announced').toHaveText(NOTICE);
  });
});

// ---------------------------------------------------------------------------
// PAUSE-TOOLBAR PART 2 (plan 74.1-31): A QUEUED UNDO NEVER SILENTLY DELETES A JUST-DRAWN
// BELT. On the third re-walk an Undo sent behind a paused draw folded on Play and
// deleted that belt with no message (log seq 11 DrawBelt, seq 12 Undo and Delete). The
// rule (a default the maintainer can overturn): while edits made on a paused
// board have not landed, Undo and Redo are held on the client. The buttons render
// disabled with a title saying why, Ctrl+Z sends nothing and the status says to press
// Play. The hold ends on the first scene packet whose tick differs from the one on screen
// when Play, Step or a board swap was requested.
// ---------------------------------------------------------------------------

const HOLD_COPY = 'Paused - press Play before undo or redo';

test.describe('a paused board holds Undo and Redo behind queued edits', () => {
  test('UNDO-HOLD: paused, a Place on the wire, then Ctrl+Z and the Undo button send nothing until a later tick lands', async ({
    page,
  }) => {
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;
    // An empty keyframe with both stacks non-empty, so Undo and Redo are enabled and
    // the camera stays at its boot transform for the Place below.
    h.inject(buildPacket({ tick: 5, canUndo: true, canRedo: true }));
    const undo = page.locator('header button[aria-label="Undo"]');
    const redo = page.locator('header button[aria-label="Redo"]');
    await expect(undo).toBeEnabled();
    await expect(redo).toBeEnabled();

    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();

    const item = page.getByRole('button', { name: /Source/ });
    await item.click();
    await expect(item).toHaveAttribute('aria-pressed', 'true');
    const drop = await screenCellCentre(page, 12, 8);
    await page.mouse.move(drop.x, drop.y);
    await page.mouse.down();
    await page.mouse.up();
    await expectExactlyOneFrame(page, h, CMD.Place);
    await expect(readoutOf(page)).toHaveText(NOTICE);

    const undos = (): number => h.sent.filter((f) => f[0] === CMD.Undo || f[0] === CMD.Redo).length;

    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+Shift+z');
    await page.keyboard.press('Control+y');
    await expect(readoutOf(page), 'the held undo says what to do').toHaveText(HOLD_COPY);
    await expect(undo, 'Undo is held while the paused edit is queued').toBeDisabled();
    await expect(redo, 'Redo is held while the paused edit is queued').toBeDisabled();
    await expect(undo).toHaveAttribute('title', /press Play/);
    await expect(redo).toHaveAttribute('title', /press Play/);
    // A click on the held button: dispatched straight at the element, so a disabled
    // button that still had a live handler would be caught.
    await undo.dispatchEvent('click');
    await redo.dispatchEvent('click');
    await page.waitForTimeout(250);
    expect(undos(), 'no Undo or Redo frame reached the socket while the edit was queued').toBe(0);

    // A paused host DRAINS: it keeps ticking with input held (`RunState::Draining`), so a
    // later tick while still paused is not evidence the edit landed. The hold stays.
    h.inject(buildPacket({ tick: 6, full: false, canUndo: true, canRedo: true }));
    await expect.poll(() => page.evaluate(() => (window as unknown as { __fabrico: { scene(): { tick: number } } }).__fabrico.scene().tick)).toBe(6);
    await page.waitForTimeout(150);
    await expect(undo, 'a draining tick while paused does not end the hold').toBeDisabled();
    await page.keyboard.press('Control+z');
    expect(undos(), 'still nothing on the wire').toBe(0);

    // Play, then the host's next packet at a later tick: the queued edit has landed.
    await page.getByRole('button', { name: 'Play' }).click();
    h.inject(buildPacket({ tick: 7, full: false, canUndo: true, canRedo: true }));
    await expect(undo, 'Undo is available again once a later tick lands').toBeEnabled();
    await expect(redo).toBeEnabled();
    await expect(undo).toHaveAttribute('title', 'Undo (Ctrl+Z)');
    await page.keyboard.press('Control+z');
    await expect.poll(undos, { message: 'Ctrl+Z now sends exactly one Undo' }).toBe(1);
    await page.waitForTimeout(150);
    expect(undos(), 'and no late duplicate').toBe(1);
    expect(h.sent[h.sent.length - 1][0], 'the frame is an Undo').toBe(CMD.Undo);
  });
});

// ---------------------------------------------------------------------------
// Review round 5 CR-01 (plan 74.1-35): A BOARD SWAP ENDS THE HOLD ONLY ON ITS OWN KEYFRAME.
//
// The host now discards every edit queued on the board a swap replaces, at the swap
// (`install_swapped_host`). Before this plan New, an example and Open ended the hold at
// the REQUEST, on the next packet whose tick moved, while a draining host was still
// ticking the OLD board with the edits queued. The rule (a default the
// maintainer can overturn): a swap request marks the hold, and only a timeline-restructure
// keyframe (`full` and not `resync`, the one `producer.reset` emits at the swap) ends it.
// Play and Step keep the tick rule.
// ---------------------------------------------------------------------------

/** Pause, then commit one Place on the wire, so the undo hold is set. */
async function pauseAndPlace(
  page: import('@playwright/test').Page,
  h: Awaited<ReturnType<typeof mockRenderSocket>>,
): Promise<void> {
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
  const item = page.getByRole('button', { name: /Source/ });
  await item.click();
  await expect(item).toHaveAttribute('aria-pressed', 'true');
  const drop = await screenCellCentre(page, 12, 8);
  await page.mouse.move(drop.x, drop.y);
  await page.mouse.down();
  await page.mouse.up();
  await expectExactlyOneFrame(page, h, CMD.Place);
  await expect(readoutOf(page)).toHaveText(NOTICE);
  await page.keyboard.press('Escape');
}

/** Wait until the scene on screen reads `tick`. */
async function sceneTickIs(page: import('@playwright/test').Page, tick: number): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __fabrico: { scene(): { tick: number } } }).__fabrico.scene().tick,
      ),
    )
    .toBe(tick);
}

/** Click through the discard guard if one opened (the mock board is normally clean). */
async function discardIfGuarded(page: import('@playwright/test').Page): Promise<void> {
  const panel = page.locator('.fab-dialog-panel');
  if (await panel.isVisible().catch(() => false)) {
    await panel.getByRole('button', { name: 'Discard' }).click();
  }
  await expect(panel).toBeHidden();
}

test.describe('a board swap ends the undo hold only on its own keyframe', () => {
  test('SWAP-HOLD-NEW: paused, a Place, toolbar New: a draining tick keeps the hold, the new board keyframe ends it', async ({
    page,
  }) => {
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;
    h.inject(buildPacket({ tick: 5, canUndo: true, canRedo: true }));
    const undo = page.locator('header button[aria-label="Undo"]');
    const redo = page.locator('header button[aria-label="Redo"]');
    await expect(undo).toBeEnabled();

    await pauseAndPlace(page, h);
    await expect(undo, 'held behind the queued Place').toBeDisabled();
    const undos = (): number => h.sent.filter((f) => f[0] === CMD.Undo || f[0] === CMD.Redo).length;

    await page.getByRole('button', { name: 'New' }).click();
    await discardIfGuarded(page);
    await expect.poll(() => h.controls.includes('new'), { message: 'New went on the wire' }).toBe(true);

    // The host may still be draining the OLD board when New is serviced (it latches the
    // swap until the drain freezes): a tick from that drain is not the new board.
    h.inject(buildPacket({ tick: 6, full: false, canUndo: true, canRedo: true }));
    await sceneTickIs(page, 6);
    await page.waitForTimeout(150);
    await expect(undo, 'a draining tick after New does not end the hold').toBeDisabled();
    await expect(redo).toBeDisabled();
    await page.keyboard.press('Control+z');
    await expect(readoutOf(page), 'the held undo says what to do').toHaveText(HOLD_COPY);
    await page.waitForTimeout(150);
    expect(undos(), 'Ctrl+Z sends nothing before the new board arrives').toBe(0);

    // The swap's keyframe (`full`, not a resync): the host discarded the old board's
    // edits before emitting it, so the hold ends and Undo follows this board.
    h.inject(buildPacket({ tick: 0, full: true, canUndo: true, canRedo: false }));
    await sceneTickIs(page, 0);
    await expect(undo, 'the new board keyframe ends the hold').toBeEnabled();
    await expect(redo, 'Redo follows the keyframe').toBeDisabled();
    await expect(
      readoutOf(page),
      'the readout drops the held copy at once (the edits it named no longer exist)',
    ).toHaveText('', { timeout: 1000 });
    await page.keyboard.press('Control+z');
    await expect.poll(undos, { message: 'Ctrl+Z now sends exactly one Undo' }).toBe(1);
  });
});

test.describe('a board swap ends the undo hold only on its own keyframe (the other paths and the terms)', () => {
  test('SWAP-HOLD-NO-SWAP: paused, a Place, then a restructure keyframe with no swap requested keeps the hold', async ({
    page,
  }) => {
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;
    h.inject(buildPacket({ tick: 5, canUndo: true, canRedo: true }));
    const undo = page.locator('header button[aria-label="Undo"]');
    await expect(undo).toBeEnabled();
    await pauseAndPlace(page, h);
    await expect(undo).toBeDisabled();

    // A restructure keyframe (`full`, not a resync) that no swap of ours asked for.
    h.inject(buildPacket({ tick: 6, full: true, canUndo: true, canRedo: true, resync: false }));
    await sceneTickIs(page, 6);
    await page.waitForTimeout(200);
    await expect(undo, 'a keyframe with no swap requested does not end the hold').toBeDisabled();
    await page.keyboard.press('Control+z');
    await expect(readoutOf(page)).toHaveText(HOLD_COPY);
  });

  test('SWAP-HOLD-RESYNC: paused, a Place, New, a lag-resync keyframe keeps the hold, the restructure keyframe ends it', async ({
    page,
  }) => {
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;
    h.inject(buildPacket({ tick: 5, canUndo: true, canRedo: true }));
    const undo = page.locator('header button[aria-label="Undo"]');
    await expect(undo).toBeEnabled();
    await pauseAndPlace(page, h);

    await page.getByRole('button', { name: 'New' }).click();
    await discardIfGuarded(page);
    await expect.poll(() => h.controls.includes('new'), { message: 'New went on the wire' }).toBe(true);

    // A transport's lag resync of the CURRENT keyframe (the old board, same tick): the
    // timeline did not move, so it is not the swap.
    // It carries one machine so its arrival is visible on the scene (the tick is unchanged).
    h.inject(buildPacket({ tick: 5, full: true, canUndo: true, canRedo: true, resync: true, nodes: [MACHINE] }));
    await expect
      .poll(
        () =>
          page.evaluate(
            () => (window as unknown as { __fabrico: { scene(): { nodes: unknown[] } } }).__fabrico.scene().nodes.length,
          ),
        { message: 'the resync keyframe was applied' },
      )
      .toBe(1);
    await page.waitForTimeout(200);
    await expect(undo, 'a lag-resync keyframe does not end the hold').toBeDisabled();

    h.inject(buildPacket({ tick: 0, full: true, canUndo: true, canRedo: false, resync: false }));
    await sceneTickIs(page, 0);
    await expect(undo, 'the restructure keyframe (the swap) ends the hold').toBeEnabled();
  });
});
