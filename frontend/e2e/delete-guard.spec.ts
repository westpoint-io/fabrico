import { test, expect, type Page } from './support/mockTest';
import {
  CMD,
  buildPacket,
  expectExactlyOneFrame,
  mockRenderSocket,
  screenCellCentre,
  waitForChrome,
  type Harness,
  type InjectBelt,
  type InjectNode,
  waitForBoard,
} from './support/wire';

// delete-guard.spec.ts (REND-03, Phase 14-09; re-based on the CURRENT wire in
// 21-08) — the delete-with-in-flight-items guard proven at the UI edge.
//
// When a delete target still carries in-flight items, the guard dialog intercepts
// BEFORE any `Delete` command is issued and offers three choices. We drive the
// production UI through the same `page.routeWebSocket` harness as
// emits-command.spec.ts and assert the EMITTED GridCommand bytes (Delete = disc 1
// post the 17-02 renumber), never canvas pixels:
//   - the guard appears and sends NO command before a choice is made, with focus
//     moved into the described dialog and Tab trapped inside it (a step);
//   - Cancel        → ZERO Delete frames; then the DOM delete control on the same
//                     machine lands on the same guard (a step);
//   - Delete anyway → EXACTLY ONE disc-1 frame (core BELT-08 discards the items);
//   - Drain first   → EXACTLY ONE disc-1 frame, only AFTER the injected belt item
//                     count is drained to zero (passive poll via window.__fabrico);
//   - a full keyframe mid-guard or mid-drain closes the guard and sends nothing.
//
// The "docked to the machine" read is the host-authoritative link graph now
// (gestures.beltDockedToNode matches belt.docks[].node — WR-02), so the fixture
// belt carries a REAL Tail dock naming the machine's handle, not an endpoint-cell
// coincidence. The drain is a UI-orchestrated wait (no stop-feed command): we
// simulate the belt draining by injecting diff packets that decrement its item
// count, and assert the "Draining… N left" indicator tracks it, then the single
// Delete fires.
//
// The live specs walk the rest on the real host: a belt carrying items opening the
// guard (89-belt-delete) and the delete control deleting a clear machine
// (08-delete-control).

/** A SOURCE at (12,8) with its catalog Out port (own cell, faces E). */
const MACHINE: InjectNode = {
  id: 1,
  kind: 0,
  cell_x: 12,
  cell_y: 8,
  ports: [{ index: 0, cell_x: 12, cell_y: 8, side: 1, role: 1 }],
};

/** A drawn belt Tail-docked to the machine's Out port, carrying `items`. */
const beltCarrying = (items: number): InjectBelt => ({
  id: 3,
  tiles: [
    [13, 8],
    [14, 8],
    [15, 8],
    [16, 8],
  ],
  itemCount: items,
  docks: [{ end: 'Tail', node: 1, port: 0 }],
});

/**
 * Inject a machine + an item-carrying docked belt, select the machine, and press
 * Delete — landing on the guard. Asserts the dialog appears and NO command was
 * sent yet. Returns the harness for the per-outcome assertions.
 */
async function openGuard(page: Page, items: number): Promise<Harness> {
  const h = await mockRenderSocket(page);
  await page.goto('/');
  await waitForChrome(page);
  await h.connected;

  h.inject(buildPacket({ nodes: [MACHINE], belts: [beltCarrying(items)] }));
  await waitForBoard(page, { machines: 1 });

  // Select the machine (click, no drag), then press Delete → the guard intercepts.
  const at = await screenCellCentre(page, MACHINE.cell_x, MACHINE.cell_y);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.press('Delete');

  // The guard appeared; NO command was issued before a choice is made.
  await expect(page.locator('.fab-dialog-panel')).toBeVisible();
  await expect(page.locator('.fab-dialog-panel')).toContainText(
    'Delete with items still moving?',
  );
  await page.waitForTimeout(150);
  expect(h.sent.length, 'no command before a guard choice').toBe(0);
  return h;
}

test.describe('Delete guard intercepts a delete of an item-carrying element (REND-03)', () => {
  test('the guard appears and sends NO command before a choice', async ({ page }) => {
    test.setTimeout(60_000);
    await openGuard(page, 2);
    // openGuard already asserts the dialog + zero frames.

    // DeleteGuardDialog keeps its own focus and Tab-trap code (QuitGuardDialog copies
    // it rather than sharing it), so the quit dialog's Tab-trap test can't stand in.
    await test.step('WR-05: opening moves focus into the described dialog and traps Tab within it', async () => {
      const panel = page.locator('.fab-dialog-panel');
      // Focus moved INTO the dialog on open - the panel itself (tabIndex=-1), so no
      // destructive action is pre-selected. An AT user now lands on the labelled +
      // described alertdialog and cannot reach "Delete anyway" without perceiving
      // the data-loss warning.
      await expect(panel).toBeFocused();

      // The data-loss body is wired as the dialog's accessible description.
      await expect(panel).toHaveAttribute('aria-describedby', 'fab-delete-guard-desc');
      await expect(page.locator('#fab-delete-guard-desc')).toBeVisible();

      // Focus trap: Shift+Tab from the panel wraps to the LAST control (never
      // escaping to the chrome behind the modal); Tab from the last wraps to the
      // first.
      await page.keyboard.press('Shift+Tab');
      await expect(page.getByRole('button', { name: 'Delete anyway' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    });
  });

  test('Cancel issues NOTHING and closes the guard', async ({ page }) => {
    test.setTimeout(60_000);
    const h = await openGuard(page, 2);

    await page.getByRole('button', { name: 'Cancel' }).click();

    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    await page.waitForTimeout(150);
    expect(h.sent.length, 'Cancel emits zero Delete frames').toBe(0);

    // The DOM delete control (IX-04, 30-06), the trash button glued to a selected machine's
    // ring, routes through the SAME gestures.requestDelete path as the keyboard Delete, so it
    // must land on the same guard: there is no second, unguarded delete path in the React
    // chrome (threat T-30-01). The machine is still selected after the Cancel above.
    await test.step('clicking it with items IN FLIGHT opens the guard and emits NOTHING — identical to the keyboard Delete', async () => {
      // The discoverable control is up (accessible name "Delete machine").
      await expect(page.getByRole('button', { name: 'Delete machine' })).toBeVisible();

      // Items in flight → requestDelete defers to the guard; NO command yet.
      await page.getByRole('button', { name: 'Delete machine' }).click();

      await expect(page.locator('.fab-dialog-panel')).toBeVisible();
      await expect(page.locator('.fab-dialog-panel')).toContainText(
        'Delete with items still moving?',
      );
      await page.waitForTimeout(150);
      expect(h.sent.length, 'the DOM button emits no Delete before a guard choice').toBe(0);

      // And resolving the guard with "Delete anyway" emits the single Delete — the
      // same guarded outcome the keyboard path produces.
      await page.getByRole('button', { name: 'Delete anyway' }).click();
      await expectExactlyOneFrame(page, h, CMD.Delete);
    });
  });

  test('Delete anyway issues EXACTLY ONE Delete (disc 1)', async ({ page }) => {
    const h = await openGuard(page, 2);

    await page.getByRole('button', { name: 'Delete anyway' }).click();

    await expect.poll(() => h.sent.length).toBe(1);
    expect(h.sent[0][0], 'Delete discriminant').toBe(CMD.Delete);
    await page.waitForTimeout(150);
    expect(h.sent.length, 'no late duplicate frame').toBe(1);
  });

  test('a full keyframe mid-guard cancels the dialog and issues NOTHING (WR-06)', async ({
    page,
  }) => {
    const h = await openGuard(page, 2);

    // A host-initiated full:true keyframe (undo/redo/load fold) remints
    // handles from 0 — the guard's captured handle may now name a DIFFERENT
    // node, so the dialog must die with the keyframe like the selection does.
    h.inject(buildPacket({ nodes: [MACHINE], belts: [beltCarrying(2)], tick: 2 }));

    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    await page.waitForTimeout(150);
    expect(h.sent.length, 'a keyframe-cancelled guard emits no Delete').toBe(0);
  });

  test('a full keyframe mid-DRAIN stops the poll: zero-count must NOT fire a stale-handle Delete (WR-06)', async ({
    page,
  }) => {
    const h = await openGuard(page, 2);

    await page.getByRole('button', { name: 'Drain first' }).click();
    await expect(page.locator('.fab-dialog-panel')).toContainText('Draining');

    // The keyframe carries the belt already drained to zero. Without the
    // guard cancel, the drain zero-poll would immediately commitDelete
    // against the pre-keyframe handle — the wrong-target Delete T-21-08
    // closed for selection. The guard must close and NOTHING may emit.
    h.inject(buildPacket({ nodes: [MACHINE], belts: [beltCarrying(0)], tick: 2 }));

    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    await page.waitForTimeout(200);
    expect(h.sent.length, 'no Delete after a mid-drain keyframe').toBe(0);
  });

  test('Drain first waits for the belt to clear, THEN issues one Delete (disc 1)', async ({
    page,
  }) => {
    const h = await openGuard(page, 2);

    // Enter the passive drain (Cancel-only) state.
    await page.getByRole('button', { name: 'Drain first' }).click();
    await expect(page.locator('.fab-dialog-panel')).toContainText('Draining');
    // No Delete yet — the belt still carries items.
    expect(h.sent.length, 'no Delete while items remain').toBe(0);

    // Simulate the belt draining: decrement to 1, then to 0 (diff packets upsert
    // the same belt id). The "Draining… N left" indicator tracks the live count.
    h.inject(buildPacket({ belts: [beltCarrying(1)], full: false, tick: 2 }));
    await expect(page.locator('.fab-dialog-panel')).toContainText('1 left');
    expect(h.sent.length, 'still no Delete at 1 item').toBe(0);

    h.inject(buildPacket({ belts: [beltCarrying(0)], full: false, tick: 3 }));

    // Reaching zero issues EXACTLY ONE Delete and closes the guard.
    await expect.poll(() => h.sent.length).toBe(1);
    expect(h.sent[0][0], 'Delete discriminant').toBe(CMD.Delete);
    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    await page.waitForTimeout(150);
    expect(h.sent.length, 'no late duplicate frame after drain').toBe(1);
  });
});
