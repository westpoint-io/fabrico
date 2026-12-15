import { test, expect } from './support/mockTest';
import {
  CMD,
  buildPacket,
  mockRenderSocket,
  nubAnchor,
  screenCellCentre,
  screenPoint,
  waitForChrome,
  type Harness,
  type InjectNode,
  waitForBoard,
} from './support/wire';

// port-gestures.spec.ts - a port-to-port belt draw through the production UI, asserted on the
// EMITTED binary GridCommand frames (never canvas pixels) over the routeWebSocket mock
// (support/wire.ts). Both tests depend on when the host's answers arrive, which only the mock
// can control:
//
//   CTRL-02: Belt tool, press ON an Out nub, draw to a second node's In nub: one DrawBelt
//     frame, then the two follow-up Dock frames in Tail-then-Head order once both the accept
//     and a packet holding the minted belt are in. It runs once per order of the two.
//   T-88-11: a belt still owed its Docks when this page's New lands sends nothing more on the
//     new board. Its first step is the control: the same keyframe with no New, and the Docks go.
//
// The single gestures this file used to drive (a belt end handle onto a nub, a drag from an Out
// dot, a release inside the In dot, the rotate handle) are walked on the real host by the live
// belt specs.

// ---------------------------------------------------------------------------
// Fixture geometry - all anchors come from the shared geometry helpers
// (frontend/shared/geometry.ts, GATE-01); no arithmetic is spelled out here.
// Identity camera: screen px == world px.
// ---------------------------------------------------------------------------

/**
 * A FACTORY-shaped node (kind 2, 3x3) at (10,8) with its catalog ports resolved
 * to world cells: In (10,9) W, Out (12,9) E, Fault (11,10) S.
 */
const FACTORY: InjectNode = {
  id: 7,
  kind: 2,
  cell_x: 10,
  cell_y: 8,
  w: 3,
  h: 3,
  ports: [
    { index: 0, cell_x: 10, cell_y: 9, side: 3, role: 0 },
    { index: 1, cell_x: 12, cell_y: 9, side: 1, role: 1 },
    { index: 2, cell_x: 11, cell_y: 10, side: 2, role: 2 },
  ],
};

/** A SINK (kind 7, 1x1) at (17,9): In on its own cell, faces W → cell (16,9). */
const SINK: InjectNode = {
  id: 8,
  kind: 7,
  cell_x: 17,
  cell_y: 9,
  ports: [{ index: 0, cell_x: 17, cell_y: 9, side: 3, role: 0 }],
};

/**
 * A 4-tile belt (13,9)→(16,9). Its Tail end (13,9) sits on the cell the
 * factory Out port faces, travelling away — the exact acceptsDock geometry —
 * so a Tail dock onto the Out nub arms.
 */
const BELT_TILES: [number, number][] = [
  [13, 9],
  [14, 9],
  [15, 9],
  [16, 9],
];

/** The factory Out nub's world/screen anchor: the E-side nub of its cell (12,9). */
const OUT_NUB = nubAnchor(12, 9, 1); // side E=1
/** The sink In nub's world/screen anchor: the W-side nub of its cell (17,9). */
const IN_NUB = nubAnchor(17, 9, 3); // side W=3

test.describe('Phase 21 port gestures emit correct wire bytes (CTRL-01/02/03)', () => {
  // Plan 88-06 (D-06): the Docks wait for BOTH the DrawBelt's accept, which names the minted
  // belt, and a packet that holds it. Neither transport orders a verdict against a render
  // packet, so both orders are driven through the real App send seam. Until plan 88-06 the
  // Docks went out on the packet alone, matched by the belt's exact cells.
  for (const order of ['accept before packet', 'packet before accept'] as const) {
  test(`CTRL-02: port-to-port draw emits DrawBelt, then Tail+Head Docks after its accept and its packet (${order})`, async ({
    page,
  }) => {
    // The host's diff for the tick that folded the DrawBelt (a full keyframe would be a
    // remint, a different case): belt 9 with the routed tiles.
    const echo = () => buildPacket({ full: false, tick: 2, belts: [{ id: 9, tiles: BELT_TILES }] });
    // `h` is read inside the callback only once the page sends, by which time it is set.
    const h: Harness = await mockRenderSocket(page, {
      answerGesture: (frame) => {
        if (frame[0] !== CMD.DrawBelt) return undefined;
        if (order === 'packet before accept') h.inject(echo());
        return { accept: [9] };
      },
    });
    await page.goto('/');
    await waitForChrome(page);
    await h.connected;

    h.inject(buildPacket({ nodes: [FACTORY, SINK] }));
    await waitForBoard(page, { machines: 2 });

    // Arm the Belt tool, press WITHIN the Out nub's hit radius (records the
    // source dock, seeds the draw at the port's facing cell (13,9)), drag a
    // straight path east, release on the sink's In nub (records the Head dock;
    // the facing cell (16,9) is already the last drawn cell).
    // Prefix-matched, not exact: this Belt tool title is user-facing COPY that
    // doubles as a SELECTOR, so an exact match makes every copy edit a
    // five-spec breakage (52-05). `Draw belts` stays unique in the palette.
    await page.getByTitle(/^Draw belts/).click();
    const outNub = await screenPoint(page, OUT_NUB);
    const inNub = await screenPoint(page, IN_NUB);
    await page.mouse.move(outNub.x, outNub.y);
    await page.mouse.down();
    for (const cx of [14, 15, 16]) {
      const p = await screenCellCentre(page, cx, 9);
      await page.mouse.move(p.x, p.y);
    }
    await page.mouse.move(inNub.x, inNub.y);
    await page.mouse.up();

    // Exactly ONE DrawBelt lands first — the follow-up Docks must NOT ride the
    // same handler (a same-batch Dock would reference an unminted belt handle).
    await expect.poll(() => h.sent.length).toBeGreaterThanOrEqual(1);
    expect(
      Array.from(h.sent[0]),
      'DrawBelt{cells: (13,9)..(16,9)} — zigzag varintI cell pairs',
    ).toEqual([CMD.DrawBelt, 4, 26, 18, 28, 18, 30, 18, 32, 18]);
    if (order === 'accept before packet') {
      // The accept is in and no packet holds belt 9: nothing more may go out yet.
      await page.waitForTimeout(300);
      expect(h.sent.length, 'no Dock before a packet holds the minted belt').toBe(1);
      h.inject(echo());
    }

    // The echo watcher emits BOTH Docks in recorded order: Tail (source) first,
    // then Head (destination).
    await expect.poll(() => h.sent.length).toBe(3);
    expect(Array.from(h.sent[1]), 'Dock{belt:9, end:Tail, node:7, port:1} first').toEqual([
      CMD.Dock,
      9,
      1,
      7,
      1,
    ]);
    expect(Array.from(h.sent[2]), 'Dock{belt:9, end:Head, node:8, port:0} second').toEqual([
      CMD.Dock,
      9,
      0,
      8,
      0,
    ]);
    expect(h.sentHeaders[1]?.generation, "the Docks carry the accept's generation").toBe(0);
    expect(h.sentHeaders[2]?.generation).toBe(0);
    await page.waitForTimeout(150);
    expect(h.sent.length, 'no late duplicate frames').toBe(3);
  });
  }

  // Phase 88 security (T-88-11, T-88-17): App's one call into the gesture controller's
  // `onSwap` (the swap-keyframe arm of the packet handler in `App.tsx`) ends every held belt
  // when the page's own New lands. The swap keyframe here holds the packet's swap floor at 0,
  // so the floor cannot end the belt and that App line is the only thing that can: removed, the
  // IN-01 branch names the belt and both machines again on the new board and sends two Docks
  // onto it. (The floor on its own is `gestures.test.ts`'s "a Load this page did not ask for"
  // case.) The control runs first, on its own page load: the same keyframe with no swap asked
  // for, as an Undo's would, and the Docks go out. The fixture can produce them, so the silence
  // in the New step is the App call's doing.
  test(`T-88-11: a belt held on its Docks ends with nothing sent when this page's New lands (after New)`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    for (const [i, leg] of (['control: no swap asked', 'after New'] as const).entries()) {
      await test.step(`T-88-11: a belt held on its Docks ends with nothing sent when this page's New lands (${leg})`, async () => {
        if (i > 0) await page.reload();
        const h: Harness = await mockRenderSocket(page, {
          // Accepted as belt 9 in table 1: an Undo queued ahead of the draw on a paused board
          // folded first, as in `gestures.test.ts`'s IN-01 case.
          answerGesture: (frame) => (frame[0] === CMD.DrawBelt ? { accept: [9], generation: 1 } : undefined),
        });
        await page.goto('/');
        await waitForChrome(page);
        await h.connected;

        h.inject(buildPacket({ nodes: [FACTORY, SINK] }));
        await waitForBoard(page, { machines: 2 });

        // The CTRL-02 draw: press on the Out nub, drag east, release on the sink's In nub.
        await page.getByTitle(/^Draw belts/).click();
        const outNub = await screenPoint(page, OUT_NUB);
        const inNub = await screenPoint(page, IN_NUB);
        await page.mouse.move(outNub.x, outNub.y);
        await page.mouse.down();
        for (const cx of [14, 15, 16]) {
          const p = await screenCellCentre(page, cx, 9);
          await page.mouse.move(p.x, p.y);
        }
        await page.mouse.move(inNub.x, inNub.y);
        await page.mouse.up();
        await expect.poll(() => h.sent.length).toBe(1);
        expect(h.sent[0][0], 'the DrawBelt').toBe(CMD.DrawBelt);
        // No packet of table 1 has come: the belt is held on its Docks.
        await page.waitForTimeout(300);
        expect(h.sent.length, 'PRECONDITION: the Docks are owed, none sent yet').toBe(1);

        if (leg === 'after New') {
          await page.getByRole('button', { name: 'New' }).click();
          const guard = page.locator('.fab-dialog-panel');
          if (await guard.isVisible().catch(() => false)) {
            await guard.getByRole('button', { name: 'Discard' }).click();
          }
          await expect.poll(() => h.controls.includes('new'), { message: 'New went on the wire' }).toBe(true);
        }

        // A keyframe of generation 2 holding the same machines and a belt on exactly the drawn
        // cells, every handle new, so table 1's packet never comes. Its swap floor is held at 0
        // (see above).
        h.inject(
          buildPacket({
            full: true,
            tick: 0,
            generation: 2,
            swapFloor: 0,
            nodes: [
              { ...FACTORY, id: 17 },
              { ...SINK, id: 18 },
            ],
            belts: [{ id: 19, tiles: BELT_TILES }],
          }),
        );

        if (leg === 'after New') {
          await page.waitForTimeout(500);
          expect(
            h.sent.map((f) => f[0]),
            "nothing past the DrawBelt: this page's New ended the held belt, so no Dock lands on the new board",
          ).toEqual([CMD.DrawBelt]);
        } else {
          await expect.poll(() => h.sent.length, 'the Docks go out on the same keyframe with no swap asked').toBe(3);
          expect(Array.from(h.sent[1]), 'Dock{belt:19, end:Tail, node:17, port:1}').toEqual([CMD.Dock, 19, 1, 17, 1]);
          expect(Array.from(h.sent[2]), 'Dock{belt:19, end:Head, node:18, port:0}').toEqual([CMD.Dock, 19, 0, 18, 0]);
          expect(h.sentHeaders[1]?.generation, 'addressed in the newest table').toBe(2);
        }
      });
    }
  });
});
