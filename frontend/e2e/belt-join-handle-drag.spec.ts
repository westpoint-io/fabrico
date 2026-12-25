import { test, expect, type Page } from './support/mockTest';
import {
  buildPacket,
  mockRenderSocket,
  screenCellCentre,
  waitForChrome,
  type InjectBelt,
} from './support/wire';

// belt-join-handle-drag.spec.ts - the two releases on empty floor that a belt end in the drop
// hit set could break, read through the overlay's own recorded state and never through pixels.
//
// A belt's end handle dragged onto another belt's end joins the two runs; the live belt specs
// walk that join on the real host (`e2e-live/74.1-belt-join-both-ways.live.spec.ts`). Putting
// belt ends into the hit set put them at the very point a cancel is released on, so the two
// shipped verdicts on a release over nothing are kept here, side by side:
//
//   - A STRANDED-RING drag released on empty floor sends nothing and FLASHES: the user aimed
//     at something and missed, and the flash says where.
//   - A selected belt's HANDLE drag released on empty floor sends nothing and does NOT flash:
//     that is the documented cancel.
//
// Each is the other's control: the same release shape, the opposite flash.
//
// NO PIXEL ASSERTION, deliberately. No pixel-guard fixture holds a drag in flight, and
// D-07 means the resting board is unchanged, so a screenshot here would either be
// redundant or would mint a baseline nothing asked for.

// ---------------------------------------------------------------------------
// Fixture geometry. Two ABUTTING belts on row 9, both running EAST.
//
//   UP:   (10,9) -> (13,9). Its HEAD is (13,9), outward E.
//   DOWN: (14,9) -> (17,9). Its TAIL is (14,9), outward W.
//
// The two end tile centres are one CELL apart and their shared edge is the seam.
// `up`'s Head is `Role::Out` and `down`'s Tail is `Role::In`, which is the role
// pairing `command.rs`'s Dock arm requires of a Head (load) dock.
//
// D-05 KEEPS `ports` OFF `BeltView`, so neither hand-authored belt below carries one:
// a belt's spatial ports are DERIVED from its tiles by the same rule the host applies,
// on both sides of the wire. A fixture that invented a `ports` member would be
// encoding a field the protocol does not have.
// ---------------------------------------------------------------------------

const UP_TILES: [number, number][] = [
  [10, 9],
  [11, 9],
  [12, 9],
  [13, 9],
];
const DOWN_TILES: [number, number][] = [
  [14, 9],
  [15, 9],
  [16, 9],
  [17, 9],
];

const UP: InjectBelt = { id: 3, tiles: UP_TILES };
const DOWN: InjectBelt = { id: 4, tiles: DOWN_TILES };

/** Click (press+release, no drag) at a screen point. */
async function clickAt(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
}

test.describe('LINK-02: a belt end handle joins two belt runs', () => {
  test('CONTROL: a ring-sourced drag released on empty floor still FLASHES', async ({
    page,
  }) => {
    // The first of the two shipped controls the new hit-set entry could break. A
    // STRANDED-RING drag is a recovery attempt: the user aimed at something and
    // missed, so silence is the WINDOWS row 113 symptom and the flash is right. It is
    // asserted through the overlay's own recorded state, not through pixels.
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;

    // A belt DOCKED to a machine, then re-emitted WITHOUT the dock: the input
    // condition `detectStrandedDocks` fires on. The ring lands on the orphaned Tail.
    h.inject(
      buildPacket({
        nodes: [
          {
            id: 7,
            kind: 2,
            cell_x: 7,
            cell_y: 8,
            w: 3,
            h: 3,
            ports: [
              { index: 0, cell_x: 7, cell_y: 9, side: 3, role: 0 },
              { index: 1, cell_x: 9, cell_y: 9, side: 1, role: 1 },
              { index: 2, cell_x: 8, cell_y: 10, side: 2, role: 2 },
            ],
          },
        ],
        belts: [{ id: 3, tiles: UP_TILES, docks: [{ end: 'Tail', node: 7, port: 1 }] }],
      }),
    );
    await expect.poll(() => beltDockCount(page, 3)).toBe(1);
    h.inject(buildPacket({ tick: 2, full: false, belts: [{ id: 3, tiles: UP_TILES }] }));
    await expect.poll(() => beltDockCount(page, 3)).toBe(0);
    expect(h.sent, 'stranding emits no command of its own').toHaveLength(0);

    // Press the ring on the orphaned Tail (10,9) and release on EMPTY FLOOR, far from
    // every port and every belt end.
    const ring = await screenCellCentre(page, 10, 9);
    const empty = await screenCellCentre(page, 10, 2);
    await page.mouse.move(ring.x, ring.y);
    await page.mouse.down();
    await page.mouse.move(empty.x, empty.y, { steps: 4 });
    await latchRejectFlash(page);
    await page.mouse.up();

    // Nothing is emitted - there was no port to name - and the flash fires, which is
    // the honest WHERE with no invented reason.
    await page.waitForTimeout(150);
    expect(h.sent, 'a release on nothing addresses no port and emits nothing').toHaveLength(0);
    expect(
      await rejectFlashSeen(page),
      'a ring-sourced near-miss says WHERE it landed rather than nothing at all',
    ).toBe(true);
  });

  test('CONTROL: a HANDLE drag released on empty floor emits nothing and does NOT flash', async ({
    page,
  }) => {
    // The second control, and it is the opposite verdict on the same shape. From a
    // SELECTED BELT's endpoint handle a release on nothing is the DOCUMENTED CANCEL
    // (`21-UI-SPEC.md:137`, "No command; handle snaps back") and it is that gesture's
    // only abort. Flashing at a user who deliberately backed out would be the app
    // arguing with an intent it was told. Phase 67 measured a regression here that the
    // whole 2012-case suite stayed green through, so it is pinned per provenance.
    const h = await mockRenderSocket(page);
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;

    h.inject(buildPacket({ belts: [UP, DOWN] }));
    await expect.poll(() => beltIds(page)).toEqual([3, 4]);

    const tile = await screenCellCentre(page, 11, 9);
    await clickAt(page, tile.x, tile.y);

    const head = await screenCellCentre(page, 13, 9);
    const empty = await screenCellCentre(page, 13, 2);
    await page.mouse.move(head.x, head.y);
    await page.mouse.down();
    await page.mouse.move(empty.x, empty.y, { steps: 4 });
    await latchRejectFlash(page);
    await page.mouse.up();

    await page.waitForTimeout(150);
    expect(h.sent, 'the documented cancel emits nothing').toHaveLength(0);
    expect(
      await rejectFlashSeen(page),
      'a deliberate cancel is not argued with',
    ).toBe(false);
  });
});

/** The belt ids the page's own oracle reports, ascending. */
async function beltIds(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const hook = window.__fabrico;
    if (!hook) {
      throw new Error('window.__fabrico not installed');
    }
    const scene = hook.scene() as { belts: Array<{ id: number }> };
    return scene.belts.map((b) => b.id).sort((a, b) => a - b);
  });
}

/** One belt's dock count, as the page's own oracle reports it. */
async function beltDockCount(page: Page, id: number): Promise<number> {
  return page.evaluate((beltId) => {
    const hook = window.__fabrico;
    if (!hook) {
      throw new Error('window.__fabrico not installed');
    }
    const scene = hook.scene() as { belts: Array<{ id: number; docks: unknown[] }> };
    return scene.belts.find((b) => b.id === beltId)?.docks.length ?? -1;
  }, id);
}

/**
 * Record, on every animation frame from now on, whether the reject flash is painted. Call it
 * before the release: the flash clears itself after 180 ms, so a single read after a fixed wait
 * can come too late on a busy machine. That would fail the test that expects a flash, and pass the
 * one that expects none.
 *
 * It reads the flash Graphics' instruction count, not whether the flash function was called: zero
 * means nothing was painted, whatever was called.
 */
async function latchRejectFlash(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __fabrico?: { rejectFlashInstructions?(): number };
      __flashSeen?: boolean;
    };
    const read = w.__fabrico?.rejectFlashInstructions;
    if (typeof read !== 'function') {
      throw new Error('window.__fabrico.rejectFlashInstructions() not installed');
    }
    w.__flashSeen = false;
    const tick = (): void => {
      if (read() > 0) {
        w.__flashSeen = true;
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** What {@link latchRejectFlash} has seen, read two frames on so the release has had a frame. */
async function rejectFlashSeen(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    for (let i = 0; i < 2; i++) {
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
    }
    return (window as unknown as { __flashSeen?: boolean }).__flashSeen === true;
  });
}
