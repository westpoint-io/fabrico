import { test, expect, type Page } from './support/mockTest';
import {
  CMD,
  buildPacket,
  mockRenderSocket,
  screenCellCentre,
  waitForChrome,
  type InjectBelt,
  type InjectNode,
  waitForBoard,
} from './support/wire';

// belt-join-press-on-end.spec.ts - the role edge of the Belt tool's press on a belt end,
// asserted on the EMITTED BINARY FRAMES.
//
// A belt is a ported node in the core: its Head is `Role::Out` and its Tail `Role::In`. With
// the Belt tool armed, a press past a free Head draws a new run and docks its Tail to the
// pressed belt; the live belt specs walk that on the real host
// (`e2e-live/74.1-corner-connects.live.spec.ts`, "A CORNER OUT OF A BELT END") and read the
// sentence a press on the Head's own tile shows (`e2e-live/89-refusals-say-why.live.spec.ts`).
//
// The case kept here is the other half of the role rule, which no live test checks: a press
// on the same belt's TAIL is `Role::In`, falls through to the plain cell seed, and emits no
// Dock. Without it, an implementation that docked on ANY belt end press would pass the live
// join. Every frame is COUNTED BY KIND against a named number, never merely found, and the
// echo the wrong seed would wait for is injected anyway, so the zero Docks is measured.
//
// No pixel assertion, for the reason 74-UI-SPEC 1.4 gives: D-07 means the resting board
// is unchanged, and no pixel-guard fixture holds a draw in flight.

// ---------------------------------------------------------------------------
// Fixture geometry. ONE belt running EAST, (10,9) -> (13,9), free at both ends.
// Its HEAD is (13,9) with outward E, so its doorstep - the cell a Belt-armed press
// resolves on and seeds at since 74.1 - is (14,9). Its TAIL is (10,9) with outward W.
//
// D-05 keeps `ports` off `BeltView`, so the hand-authored belt carries none: a belt's
// spatial ports are DERIVED from its tiles by the same rule on both sides of the wire.
// ---------------------------------------------------------------------------

const TILES: [number, number][] = [
  [10, 9],
  [11, 9],
  [12, 9],
  [13, 9],
];
const BELT: InjectBelt = { id: 3, tiles: TILES };

/** A SINK (kind 7, 1x1) at (18,9): its In sits on its own cell and faces W. */
const SINK: InjectNode = {
  id: 8,
  kind: 7,
  cell_x: 18,
  cell_y: 9,
  ports: [{ index: 0, cell_x: 18, cell_y: 9, side: 3, role: 0 }],
};

/** How many frames of each GridCommand discriminant the page has emitted. */
function frameCounts(sent: Buffer[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const f of sent) {
    counts[f[0]] = (counts[f[0]] ?? 0) + 1;
  }
  return counts;
}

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

/**
 * Arm the Belt tool. Prefix-matched, not exact: the tool's title is user-facing COPY
 * that doubles as a SELECTOR, so an exact match makes every copy edit a multi-spec
 * breakage (52-05). `Draw belts` stays unique in the palette.
 */
async function armBelt(page: Page): Promise<void> {
  await page.getByTitle(/^Draw belts/).click();
}

test.describe('LINK-10: the Belt tool draws a new run off an existing belt end', () => {
  test('a press on the TAIL falls through to the plain cell seed and emits NO Dock', async ({
    page,
  }) => {
    // THE ROLE EDGE. A Tail is `Role::In`, and an In press cannot be a belt SOURCE -
    // the shipped rule, applied to a belt end for the first time. It seeds at the
    // PRESSED CELL rather than at a facing cell and records no dock at all.
    //
    // A SINK IS ON THIS BOARD ON PURPOSE, and it is what makes the case bite rather
    // than merely observe silence: the drawn run ends facing the Sink's In, so the
    // shipped auto-dock arms ITS Head dock. The gesture therefore emits a DrawBelt and
    // exactly ONE Dock, and that one Dock names the SINK. A build that wrongly docked
    // on a Tail press would emit TWO, which the count catches.
    //
    // Plan 88-06 (D-06): every DrawBelt is accepted naming the belt the host minted, the one
    // the packet below shows for its cells: the wrong seed's run, from (9,9), as 10, and the
    // positive half's, from (15,9), as 11. A DrawBelt body is `[3, cell count, x, y, ...]` with
    // each coordinate zigzag-encoded, so a non-negative x of one byte reads as `frame[2] / 2`.
    const h = await mockRenderSocket(page, {
      answerGesture: (frame) =>
        frame[0] === CMD.DrawBelt ? { accept: [frame[2] / 2 === 15 ? 11 : 10] } : undefined,
    });
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;

    h.inject(buildPacket({ nodes: [SINK], belts: [BELT] }));
    await waitForBoard(page, { machines: 1 });
    await expect.poll(() => beltIds(page)).toEqual([3]);

    await armBelt(page);

    // Press the belt's TAIL at (10,9) and draw WEST, away from the belt.
    //
    // THE TWO SEEDS DIVERGE HERE, AND THAT IS THE WHOLE CASE. Correct behaviour seeds
    // at the PRESSED CELL (10,9) - which is the belt's own tile, so the drawn path is
    // occupied and illegal. Since plan 89-09 (D-13, FAIL-02) an illegal release is still
    // SENT, as ONE DrawBelt from (10,9) with no follow-up, so the host refuses it in words;
    // until then nothing was emitted. A build that wrongly treated the In-role Tail as a
    // belt SOURCE would seed at the facing cell (9,9) instead, draw a perfectly legal
    // two-cell run, and emit a DrawBelt from (9,9) plus a Dock. So this asserts ONE
    // DrawBelt from the pressed cell and no Dock against an alternative that produces two.
    //
    // The first draft of this case pressed and released without moving AND without
    // injecting an echo, so the follow-up Dock could never have fired for ANY
    // implementation - it survived exactly the mutation it was written to catch.
    const tail = await screenCellCentre(page, 10, 9);
    await page.mouse.move(tail.x, tail.y);
    await page.mouse.down();
    for (const cx of [9, 8]) {
      const p = await screenCellCentre(page, cx, 9);
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
    await page.waitForTimeout(150);
    expect(frameCounts(h.sent), 'a Tail press seeds on its own occupied tile: one DrawBelt, to be refused').toEqual({
      [CMD.DrawBelt]: 1,
    });
    // `[3, cell count, x, y, ...]`, each coordinate zigzag-encoded (10 is 20, 9 is 18).
    expect([...h.sent[0].subarray(0, 4)], 'the DrawBelt starts on the pressed Tail tile (10,9), three cells').toEqual([
      CMD.DrawBelt,
      3,
      20,
      18,
    ]);

    // AND THE ECHO IS INJECTED ANYWAY, matching the run the WRONG seed would have
    // drawn. If a follow-up dock had been armed against it, this is the packet that
    // fires it - so the zero below is a measured absence rather than an untested path.
    h.inject(
      buildPacket({
        full: false,
        tick: 2,
        belts: [
          {
            id: 10,
            tiles: [
              [9, 9],
              [8, 9],
            ],
          },
        ],
      }),
    );
    await page.waitForTimeout(150);
    expect(frameCounts(h.sent)[CMD.Dock] ?? 0, 'a Tail press records no dock').toBe(0);

    // NOW THE POSITIVE HALF, on the same board and the same armed tool: a plain draw
    // that ENDS facing the Sink's In still auto-docks, so the machinery this case is
    // asserting the ABSENCE of is demonstrably live.
    const sent0 = h.sent.length;
    const start = await screenCellCentre(page, 15, 9);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const cx of [16, 17]) {
      const p = await screenCellCentre(page, cx, 9);
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.up();
    await expect.poll(() => h.sent.length).toBe(sent0 + 1);

    h.inject(
      buildPacket({
        full: false,
        tick: 2,
        belts: [
          {
            id: 11,
            tiles: [
              [15, 9],
              [16, 9],
              [17, 9],
            ],
          },
        ],
      }),
    );
    await expect.poll(() => h.sent.length).toBe(sent0 + 2);
    await page.waitForTimeout(150);
    expect(
      Array.from(h.sent[h.sent.length - 1]),
      'the auto-dock is LIVE on this board: Dock{belt:11, end:Head, node:8 (the Sink), port:0}',
    ).toEqual([CMD.Dock, 11, 0, 8, 0]);
  });
});
