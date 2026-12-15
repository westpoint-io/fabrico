import { test, expect, type Page } from './support/mockTest';
import {
  buildPacket,
  mockRenderSocket,
  screenCellCentre,
  waitForChrome,
  type Harness,
  type InjectNode,
  waitForBoard,
} from './support/wire';

// quit-guard.spec.ts (SAFE-03 / SAVE-05) - the confirm-before-discard guard at
// the UI edge, for the cases only the mock host can make. One QuitGuardDialog,
// parameterized by action, serves Quit and the SAVE-05 New, Open and example
// discard guard.
//
// Quit: the real Tauri onCloseRequested and getCurrentWindow().destroy() path
// can't run under Playwright (no Tauri runtime in Chromium), so the guard is
// driven through window.__fabrico.requestQuit(), which runs the same dirty-only
// decision. Kept here: the dirty-only gate (a clean board quits with no dialog, a
// dirty one opens it), the open guard blocking canvas shortcuts (CR-01), and the
// dialog discipline it shares with the delete guard: the alertdialog role and
// warning, the Tab trap with Escape and a scrim press cancelling as steps, and
// "Quit anyway" always proceeding.
//
// New and examples: a dirty New opens the 3-choice guard and sends nothing,
// Cancel keeps the board, Save saves then proceeds, a cancelled Save keeps the
// board (BL-01), and a dirty board guards both example entries. The popover's
// close paths and its focus handling run as one test. The Save-As and Open
// dialogs are the window.prompt fallback, stubbed here.
//
// The live save and load specs walk the rest on the real host: New and Open
// asking first, a clean example load, Discard, and the Unsaved badge clearing
// after a Save. The dirty transition itself is unit-tested in dirtyState.test.ts.

/** A SOURCE at (12,8) with its catalog Out port — the boot-keyframe scene. */
const MACHINE: InjectNode = {
  id: 1,
  kind: 0,
  cell_x: 12,
  cell_y: 8,
  ports: [{ index: 0, cell_x: 12, cell_y: 8, side: 1, role: 1 }],
};

/** A second machine placed via a DIFF packet — a genuine structural edit (a NEW
 *  node id absent from the prior scene) → isStructuralEdit true → dirty. */
const NEW_MACHINE: InjectNode = { id: 2, kind: 0, cell_x: 14, cell_y: 8 };

/** The fixed path the stubbed window.prompt returns for Save/Open in the dev
 *  (Chromium) fallback, so a Save-As / Open dispatches a deterministic control
 *  frame without opening a native dialog. */
const PROMPT_PATH = '/tmp/x.fab';

/**
 * Boot the app under the mock render socket, suppress the first-run welcome card
 * (set-flag-before-navigation, the v5.0 live-spec lesson) so it never overlaps the
 * assertions, and inject a full-keyframe scene with one machine. The board is
 * CLEAN after a boot keyframe (a full keyframe is never counted as a user edit).
 *
 * `opts.stubPrompt` installs a window.prompt override (returning PROMPT_PATH and
 * counting calls on window.__promptCalls) BEFORE navigation, so the SAVE-05
 * Save/Open routes dispatch a deterministic control frame and a spec can assert
 * the native dialog was NOT reached while a guard is open.
 *
 * `opts.cancelPrompt` makes that same stub return `null` (still counting calls),
 * modelling the user CANCELLING the Save-As / Open dialog. BL-01 uses it to prove
 * a cancelled Save from inside the discard guard does NOT discard the board.
 */
async function boot(
  page: Page,
  opts: { stubPrompt?: boolean; cancelPrompt?: boolean } = {},
): Promise<Harness> {
  const h = await mockRenderSocket(page);
  await page.addInitScript(() => {
    try {
      localStorage.setItem('fab.onboarding.seen.v1', '1');
    } catch {
      // locked-down webview: the card is a soft overlay, harmless if it shows.
    }
  });
  if (opts.stubPrompt) {
    await page.addInitScript(
      (args: { path: string; cancel: boolean }) => {
        (window as unknown as { __promptCalls: number }).__promptCalls = 0;
        window.prompt = (): string | null => {
          (window as unknown as { __promptCalls: number }).__promptCalls += 1;
          // BL-01: a cancelled dialog returns null (falsy path -> onSave resolves
          // false -> the discard guard must NOT proceed to swap the board).
          return args.cancel ? null : args.path;
        };
      },
      { path: PROMPT_PATH, cancel: opts.cancelPrompt ?? false },
    );
  }
  await page.goto('/');
  await waitForChrome(page);
  await h.connected;

  h.inject(buildPacket({ nodes: [MACHINE] })); // full keyframe boot
  await waitForBoard(page, { machines: 1 });
  return h;
}

/** How many times the stubbed window.prompt has been called (native-dialog proxy). */
function promptCalls(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __promptCalls?: number }).__promptCalls ?? 0,
  );
}

/** The discard guard's in-panel Save/Discard/Cancel button (scoped so the toolbar
 *  Save button never ambiguates the locator). */
function guardButton(page: Page, name: 'Cancel' | 'Discard' | 'Save') {
  return page.locator('.fab-dialog-panel').getByRole('button', { name });
}

/** Run the dirty-only quit decision; returns whether it intercepted (dirty). */
function requestQuit(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__fabrico!.requestQuit());
}

/** Dirty the board with a genuine structural edit (a NEW node on a diff packet). */
async function makeDirty(page: Page, h: Harness): Promise<void> {
  h.inject(buildPacket({ nodes: [NEW_MACHINE], full: false, tick: 2 }));
  await waitForBoard(page, { machines: 2 });
}

test.describe('Warn-on-quit only fires with unsaved changes (SAFE-03, dirty-only gate)', () => {
  test('a CLEAN board would quit with no dialog (requestQuit returns false)', async ({
    page,
  }) => {
    await boot(page);

    // A fresh boot keyframe left the board clean — the close decision does NOT
    // intercept and no dialog appears.
    expect(await requestQuit(page)).toBe(false);
    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
  });

  test('a DIRTY board intercepts the close and opens the quit alertdialog', async ({
    page,
  }) => {
    const h = await boot(page);
    await makeDirty(page, h);

    // The structural edit dirtied the board — the close decision intercepts
    // (returns true, = event.preventDefault()) and the guard appears.
    expect(await requestQuit(page)).toBe(true);
    await expect(page.locator('.fab-dialog-panel')).toBeVisible();
    await expect(page.locator('.fab-dialog-panel')).toContainText(
      'Quit with unsaved changes?',
    );
  });
});

test.describe('CR-01: the open quit guard suppresses canvas keyboard shortcuts', () => {
  test('no Rotate/Delete/Play command fires from behind the open quit dialog', async ({
    page,
  }) => {
    const h = await boot(page);
    await makeDirty(page, h);

    // Select the machine so a Rotate/Delete would have a LIVE target behind the
    // modal (the selection is deliberately NOT cleared when the dialog opens).
    const at = await screenCellCentre(page, MACHINE.cell_x, MACHINE.cell_y);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();

    // Open the quit guard (dirty board intercepts the close).
    expect(await requestQuit(page)).toBe(true);
    await expect(page.locator('.fab-dialog-panel')).toBeVisible();
    await expect(page.locator('.fab-dialog-panel')).toBeFocused();

    const sentBefore = h.sent.length;
    // While the quit guard owns the interaction, the global canvas shortcuts must
    // be FULLY suppressed - not just Escape/Tab. Before the CR-01 fix, `r` emitted
    // a Rotate GridCommand and `Delete` routed a Delete against the live factory
    // from behind the modal; `Space` toggled play. All must now be no-ops.
    await page.keyboard.press('r');
    await page.keyboard.press('Delete');
    await page.keyboard.press(' ');
    await page.waitForTimeout(150);

    expect(
      h.sent.length,
      'no GridCommand may be emitted from behind the open quit guard',
    ).toBe(sentBefore);
    // No second (delete) guard was stacked; the quit dialog is still the only one.
    await expect(page.locator('.fab-dialog-panel')).toHaveCount(1);
    await expect(page.locator('.fab-dialog-panel')).toContainText(
      'Quit with unsaved changes?',
    );
  });
});

test.describe('The quit dialog copies the DeleteGuardDialog alertdialog discipline', () => {
  async function openQuitGuard(page: Page): Promise<void> {
    const h = await boot(page);
    await makeDirty(page, h);
    expect(await requestQuit(page)).toBe(true);
    await expect(page.locator('.fab-dialog-panel')).toBeVisible();
    // Await the focus-into-panel effect so the sibling [open] effects (the Esc /
    // Tab-trap keydown listener) have also flushed before any key is driven —
    // otherwise an immediate Escape/Tab can race the listener attach.
    await expect(page.locator('.fab-dialog-panel')).toBeFocused();
  }

  test('it is a role=alertdialog with an aria-described data-loss warning', async ({
    page,
  }) => {
    await openQuitGuard(page);
    const panel = page.locator('.fab-dialog-panel');
    await expect(panel).toHaveAttribute('role', 'alertdialog');
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    // LW-01: the aria ids are action-scoped so co-rendered guards never collide.
    await expect(panel).toHaveAttribute('aria-describedby', 'fab-guard-quit-desc');
    await expect(page.locator('#fab-guard-quit-desc')).toContainText(
      'they will be lost',
    );
  });

  test('Tab is trapped within the dialog (Cancel first, "Quit anyway" danger last)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openQuitGuard(page);
    // Wait for the focus-into-panel effect to land before driving the trap, so the
    // wrap starts from the panel (active === panel), not a pre-focus body target.
    await expect(page.locator('.fab-dialog-panel')).toBeFocused();
    // Shift+Tab from the panel wraps to the LAST control (the danger button);
    // Tab from the last wraps to the FIRST (Cancel, the safe default). This also
    // pins the button ORDER: Cancel default first, danger last.
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('button', { name: 'Quit anyway' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();

    await test.step('Esc = Cancel: the dialog closes and the window is NOT quit (still dirty)', async () => {
      await page.keyboard.press('Escape');
      await expect(page.locator('.fab-dialog-panel')).toBeHidden();
      // Cancel keeps the window and does NOT clear dirty — a re-request re-intercepts.
      expect(await requestQuit(page)).toBe(true);
    });

    await test.step('scrim pointerdown = Cancel: the dialog closes', async () => {
      // The re-request above opened the guard again; wait for its focus effect.
      await expect(page.locator('.fab-dialog-panel')).toBeFocused();
      // Press on the scrim (never the panel) — the safe-default Cancel.
      await page.locator('.fab-dialog-scrim').click({ position: { x: 5, y: 5 } });
      await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    });
  });

  test('"Quit anyway" always proceeds and dismisses the guard (CANNOT-STRAND)', async ({
    page,
  }) => {
    await openQuitGuard(page);
    // The danger action always proceeds to quit — in Chromium there is no Tauri
    // window to destroy, but the guard is dismissed unconditionally so the dirty
    // flag can never strand the user unable to quit (T-34-QUIT).
    await page.getByRole('button', { name: 'Quit anyway' }).click();
    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
  });
});

// ---------------------------------------------------------------------------
// SAVE-05 discard guard: a dirty New / Open warns before discarding.
// ---------------------------------------------------------------------------

/** Dirty the board, click New, and await the 3-choice New discard guard. */
async function openNewGuard(page: Page, h: Harness): Promise<void> {
  await makeDirty(page, h);
  await page.getByRole('button', { name: 'New' }).click();
  const panel = page.locator('.fab-dialog-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Start a new board?');
  // Await the focus-into-panel effect so the sibling Esc/Tab listeners have flushed.
  await expect(panel).toBeFocused();
}

test.describe('SAVE-05: a dirty New/Open opens the 3-choice discard guard; a clean board is silent', () => {
  test('a dirty New opens the guard and dispatches NO new until a choice', async ({
    page,
  }) => {
    const h = await boot(page);
    await openNewGuard(page, h);

    // The guard is the 3-choice discard dialog: Cancel / Discard / Save (NOT the
    // 2-choice quit guard). No board swap ('new' control) fires until a choice.
    await expect(guardButton(page, 'Cancel')).toBeVisible();
    await expect(guardButton(page, 'Discard')).toBeVisible();
    await expect(guardButton(page, 'Save')).toBeVisible();
    await expect(page.locator('.fab-dialog-panel')).not.toContainText('Quit anyway');
    expect(h.controls, 'no board swap dispatched before a guard choice').not.toContain(
      'new',
    );
  });
});

test.describe('SAVE-05 discard-guard routes: Cancel keeps, Discard proceeds, Save saves-then-proceeds', () => {
  test('Cancel changes nothing (no swap, board stays dirty)', async ({ page }) => {
    const h = await boot(page);
    await openNewGuard(page, h);
    await guardButton(page, 'Cancel').click();
    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    // Nothing dispatched; the Unsaved badge is still up (the board stayed dirty).
    expect(h.controls).not.toContain('new');
    await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
  });

  test('Save saves-then-proceeds (dispatches save THEN new)', async ({ page }) => {
    const h = await boot(page, { stubPrompt: true });
    await openNewGuard(page, h);
    await guardButton(page, 'Save').click();
    await expect(page.locator('.fab-dialog-panel')).toBeHidden();
    // The Save-then-proceed order: the Save frame is dispatched, then the pending
    // New swap. The save clears dirty (honest ceiling), then the board swaps empty.
    await expect.poll(() => h.controls.includes('new')).toBe(true);
    const saveIdx = h.controls.findIndex((c) => c.startsWith('save'));
    const newIdx = h.controls.indexOf('new');
    expect(saveIdx, 'a save frame was dispatched').toBeGreaterThanOrEqual(0);
    expect(saveIdx, 'save was dispatched BEFORE the swap').toBeLessThan(newIdx);
  });
});

test.describe('BL-01: a CANCELLED Save from the discard guard must NOT discard the board', () => {
  test('New guard -> Save -> cancel the save dialog: the board is kept, no swap, not stranded', async ({
    page,
  }) => {
    // The never-saved-board case (the milestone done-test builds from empty): a
    // dirty New opens the guard, the user picks Save, then CANCELS the Save-As
    // dialog. Before the fix, onSave resolved and the guard's Save-then-proceed ran
    // the New swap unconditionally, discarding the unsaved factory. It must now keep
    // the board: no 'save' and no 'new' dispatched, the Unsaved badge stays, and the
    // guard stays open so the user can re-decide (not stranded, not silently lost).
    const h = await boot(page, { stubPrompt: true, cancelPrompt: true });
    await openNewGuard(page, h);

    await guardButton(page, 'Save').click();

    // The Save-As dialog was reached (the prompt fired) but the user cancelled it.
    await expect.poll(() => promptCalls(page)).toBe(1);
    // Give any (incorrect) proceed a chance to fire before asserting it did NOT.
    await page.waitForTimeout(150);

    // No board swap: the unsaved factory is intact.
    expect(h.controls, 'a cancelled Save must not swap the board').not.toContain('new');
    // No save frame was dispatched (the dialog was cancelled before any dispatch).
    expect(
      h.controls.some((c) => c.startsWith('save')),
      'a cancelled Save dispatches no save frame',
    ).toBe(false);
    // The board is still dirty (the Unsaved badge persists) and the guard stays open
    // so the user is neither stranded nor silently losing work.
    await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
    await expect(page.locator('.fab-dialog-panel')).toBeVisible();
    await expect(page.locator('.fab-dialog-panel')).toContainText('Start a new board?');
  });
});

// ---------------------------------------------------------------------------
// EX-02: the Examples popover — open/close paths + the A3 'example' guard on
// BOTH entries (real click path; the node vitest covers the pure halves).
// ---------------------------------------------------------------------------

test.describe('EX-02: the Examples popover open/close paths and the example guard', () => {
  const trigger = (page: Page) => page.getByRole('button', { name: 'Examples' });
  const popover = (page: Page) => page.locator('#fab-examples-popover');

  test('an outside click closes the popover; re-toggling the CTA closes it too', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await boot(page);
    await trigger(page).click();
    await expect(popover(page)).toBeVisible();
    // Click the canvas area well below the toolbar — outside the popover.
    await page.mouse.click(200, 400);
    await expect(popover(page)).toBeHidden();
    // The trigger itself toggles: open, then close, without the outside-click
    // capture listener swallowing the toggle.
    await trigger(page).click();
    await expect(popover(page)).toBeVisible();
    await trigger(page).click();
    await expect(popover(page)).toBeHidden();

    await test.step('Escape closes the popover and returns focus to the trigger', async () => {
      await trigger(page).click();
      await expect(popover(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(popover(page)).toBeHidden();
      await expect(trigger(page)).toBeFocused();
    });

    await test.step('the CTA opens the popover with an entry per scene; focus lands on entry 1', async () => {
      await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
      await trigger(page).click();
      await expect(popover(page)).toBeVisible();
      await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');
      // One entry per shipped scene, in DOM order, with the verbatim names.
      const entries = popover(page).getByRole('button');
      await expect(entries).toHaveCount(3);
      await expect(entries.nth(0)).toHaveText('Load demo scene');
      await expect(entries.nth(1)).toHaveText('Load order processing');
      await expect(entries.nth(2)).toHaveText('Load advanced pipeline');
      // Focus moved to entry 1 on open (UI-SPEC section 2).
      await expect(entries.nth(0)).toBeFocused();
    });
  });

  test('a DIRTY board guards BOTH entries with the example copy; Cancel drops the pending load', async ({
    page,
  }) => {
    const h = await boot(page);
    await makeDirty(page, h);

    // Entry 2 (order processing) on a dirty board: the 'example' guard opens
    // BEFORE anything is issued; Cancel keeps the board and dispatches nothing.
    await trigger(page).click();
    await page.getByRole('button', { name: 'Load order processing' }).click();
    const panel = page.locator('.fab-dialog-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Load an example?');
    await expect(panel).toContainText(
      'You have edits that have not been saved. If you load an example now, they will be lost.',
    );
    // 3-choice discard shape (Cancel / Discard / Save), never the quit pair.
    await expect(guardButton(page, 'Discard')).toBeVisible();
    await expect(guardButton(page, 'Save')).toBeVisible();
    await expect(panel).not.toContainText('Quit anyway');
    await guardButton(page, 'Cancel').click();
    await expect(panel).toBeHidden();
    expect(
      h.controls.some((c) => c.startsWith('load_example')),
      'Cancel drops the pending scene id — nothing issued',
    ).toBe(false);
    await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();

    // Entry 1 (the demo) is guarded EQUALLY (A3 closes the silent-discard
    // hole); Discard proceeds and the parameterized demo load dispatches.
    await trigger(page).click();
    await page.getByRole('button', { name: 'Load demo scene' }).click();
    await expect(panel).toContainText('Load an example?');
    await guardButton(page, 'Discard').click();
    await expect
      .poll(() => h.controls.includes('load_example\ndemo_scene'))
      .toBe(true);
  });
});
