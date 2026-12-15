import { test, expect, type Browser, type Page } from './support/mockTest';

// art-board.spec.ts (BOARD-01) - the checks on the art board page that stay while the
// board stays live (docs/style-bible.md section 8a):
//
//   - the tracer cell renders end to end;
//   - a second load reproduces the slate's geometry and the sampled cells' pixels;
//   - nothing on the board hides anything;
//   - the neutrality tokens: no advocacy word in the rendered text, and, as a step, the
//     board's own chrome is achromatic by saturation.
//
// The tracer cell is the pixels a reader is actually looking at. The board renders one
// cell end to end (a real .svg draft on disk -> Vite ?raw -> new GraphicsContext().svg()
// -> new Graphics(ctx) at a real zoom -> renderer.extract.canvas with an explicit
// frame and clearColor -> an HTMLCanvasElement in the DOM), and this spec reads
// getImageData off that very canvas: no encode, no decode, no screenshot, nothing
// between the assertion and the renderer's output.
//
// WHAT IT GUARDS, and why each one is a trap rather than a formality (57-RESEARCH
// F3.2, all measured):
//   - the backing store is EXACTLY the frame size. Without an explicit `frame`, cell
//     size comes from the artwork's local bounds INCLUDING STROKE EXTENTS, so two
//     directions with different stroke weights get different pixel sizes - a
//     cell-geometry violation delivered by the renderer, underneath the CSS.
//   - EVERY alpha byte is 255. `clearColor` defaults to transparent, NOT to the
//     Application background, so omitting it extracts every cell on a transparent
//     substrate of premultiplied bytes - and then a "pixels differing from the
//     substrate" gate returns ~100% for every cell INCLUDING a genuinely blank one.
//     The non-emptiness assertion below is worth nothing without the alpha one.
//   - at least 1% of pixels differ from the substrate, so a cell that tessellated to
//     nothing fails instead of reporting the cleanest result on the board.
//   - EVERY pixel is one of LOCKED_SKIN's five named ramp values. This assertion was
//     ADDED after mutation-testing (plan 57-01 task 2, mutation M3) found a real hole:
//     replacing the draft's paths with a single `fill="none" stroke="none"` path does
//     NOT produce a blank cell - Pixi's renderChildren sets `noStyle -> fillStyle =
//     { color: 0 }` and silently paints a SOLID BLACK SQUARE. The ink-ratio assertion
//     above dutifully counted 576 black pixels as "real artwork" and the whole gate
//     went green over a cell carrying no artwork at all. A colour allowlist closes it,
//     and closes two more things for free: a blank cell (ratio 0) and any antialiased
//     edge, since a blended pixel is by definition not a named ramp value.
//   - antialias is off, read from the LIVE GL context rather than from the option
//     Pixi was handed.
//
// Each test builds its own browser context with the device pixel ratio pinned at 1, so the
// mock coverage fixture never sees these pages.
//
// NO PIXEL BASELINE. The board is deliberately absent from pixel-guard.spec.ts and
// gets no toHaveScreenshot: its content is DRAFTS, and baselining drafts trains
// exactly the re-bless habit this milestone refuses. Every assertion here is a
// property of the pixels, not a comparison against a committed image.

/** The tracer cell: SOURCE at zoom 1.00 in direction A. */
const TRACER_CELL = '[data-slate-row="SOURCE@1.00"] [data-cell][data-direction="A"] canvas';

/** SOURCE is 1x1 on the 32-unit grid, so at 1.00x the frame is exactly 32 x 32 px. */
const TRACER_PX = 32;

/** LOCKED_SKIN.palette.ramp[0] - the substrate, as [r, g, b]. */
const SUBSTRATE_RGB: readonly [number, number, number] = [0x1b, 0x1f, 0x27];

/**
 * LOCKED_SKIN.palette.ramp, mirrored as `r,g,b` keys.
 *
 * Mirrored rather than imported: an assertion that read the same module the board
 * reads would agree with a broken board by construction. These are literals on purpose, and a drift here IS a finding.
 */
const RAMP_RGB: readonly string[] = [
  '27,31,39', // ramp[0] #1b1f27 - substrate
  '42,47,58', // ramp[1] #2a2f3a
  '59,66,80', // ramp[2] #3b4250
  '86,95,112', // ramp[3] #565f70
  '176,186,203', // ramp[4] #b0bacb - highlight
];

/** A cell that is at least this fraction non-substrate is carrying real artwork. */
const MIN_INK_RATIO = 0.01;

interface CellReadout {
  readonly width: number;
  readonly height: number;
  /** Pixels whose alpha byte is not 255. Must be zero. */
  readonly translucent: number;
  /** Pixels differing from the substrate in any of R, G, B. */
  readonly ink: number;
  /** Pixels whose RGB is not a named LOCKED_SKIN ramp value. Must be zero. */
  readonly foreign: number;
  /** The distinct `r,g,b` values present, most-frequent first - the failure diagnostic. */
  readonly palette: readonly string[];
  /** Total pixels. */
  readonly total: number;
}

/**
 * Wait for the board's ONLY readiness signal, then read the tracer canvas back.
 *
 * ATTACHED, not visible: the readout is an out-of-flow display:none data marker, and
 * Playwright's default `visible` state would time out on it forever. The board sets
 * this attribute exactly once, from its single boot(), after the last cell extracts -
 * so a spec cannot read a half-built board, and no polling or waitForTimeout is
 * needed (or permitted) here.
 */
async function readTracerCell(page: Page): Promise<CellReadout> {
  await page.locator('#art-board-readout[data-board-ready="1"]').waitFor({ state: 'attached' });
  return page.locator(TRACER_CELL).evaluate((el, { substrate, ramp }) => {
    const canvas = el as HTMLCanvasElement;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('tracer cell canvas has no 2d context');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const allowed = new Set(ramp);
    const counts = new Map<string, number>();
    let translucent = 0;
    let ink = 0;
    let foreign = 0;
    for (let p = 0; p < data.length; p += 4) {
      if (data[p + 3] !== 255) translucent++;
      if (
        data[p] !== substrate[0] ||
        data[p + 1] !== substrate[1] ||
        data[p + 2] !== substrate[2]
      ) {
        ink++;
      }
      const key = `${data[p]},${data[p + 1]},${data[p + 2]}`;
      if (!allowed.has(key)) foreign++;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return {
      width: canvas.width,
      height: canvas.height,
      translucent,
      ink,
      foreign,
      palette: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k),
      total: data.length / 4,
    };
  }, { substrate: SUBSTRATE_RGB as unknown as number[], ramp: RAMP_RGB as unknown as string[] });
}

test('art board: the SOURCE@1.00 direction-A cell renders end to end', async ({ browser }) => {
  // Pin DPR so the backing store never varies with the host display density (the
  // board also pins the Pixi resolution to 1 in its extract call).
  const ctx = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  try {
    await page.goto('/art-board.html');
    const cell = await readTracerCell(page);

    expect(
      { width: cell.width, height: cell.height },
      'the extracted backing store is exactly ceil(footprint * CELL_U * zoom) in both axes, ' +
        'independent of the draft stroke weight (an omitted `frame` makes it a function of stroke extents)',
    ).toEqual({ width: TRACER_PX, height: TRACER_PX });

    expect(
      cell.translucent,
      'every extracted pixel is opaque - a transparent substrate is a failure, not a styling choice, ' +
        'and it would make the non-emptiness assertion below pass vacuously',
    ).toBe(0);

    expect(
      cell.ink / cell.total,
      'the cell carries real artwork rather than a blank substrate',
    ).toBeGreaterThanOrEqual(MIN_INK_RATIO);

    expect(
      { foreign: cell.foreign, palette: cell.palette },
      "every pixel is a named LOCKED_SKIN ramp value - this is what stops a silent black " +
        "fill (Pixi's noStyle fallback) from being counted as artwork by the ink ratio above, " +
        'and it fails on any antialiased edge, since a blended pixel is not a ramp value',
    ).toEqual({ foreign: 0, palette: cell.palette });

    expect(
      await page.locator('#art-board-readout').getAttribute('data-antialias'),
      "the board's live WebGL context reports antialias off",
    ).toBe('0');

    expect(
      await page.locator('#art-board-readout').getAttribute('data-context-lost'),
      'no WebGL context was lost while the board built',
    ).toBeNull();
  } finally {
    await ctx.close();
  }
});

/* ==================================================================== *
 * The slate, read back for the second-load check
 *
 * The board is the instrument the direction lock is decided on. The board builds from
 * committed text through a fixed pipeline with no clock, no RNG and no ticker, so two
 * loads must agree in geometry and in pixels; if they don't, every comparison on the
 * board is comparing noise as well as artwork.
 *
 * THE SPEC MEASURES FOR ITSELF. `data-slate-row`, `data-cell` and `data-direction` are
 * LOCATORS; every judgement comes from getBoundingClientRect, getComputedStyle or
 * getImageData, never from a `data-` attribute the board published about itself.
 * ==================================================================== */

/** One row of the slate, as measured - never as the board describes itself. */
interface RowGeometry {
  readonly row: string;
  /** Per cell: direction + the geometry that must be identical across loads. */
  readonly cells: readonly {
    readonly direction: string;
    readonly box: string;
    readonly canvas: string;
  }[];
}

interface SlateReadout {
  readonly rows: readonly RowGeometry[];
  /** FNV-1a over three sampled cells' RGBA buffers - one 1x1, one 2x3, one 3x3. */
  readonly digests: Readonly<Record<string, string>>;
}

/** The three idempotency samples: one 1x1 subject, one 2x3, one 3x3. */
const DIGEST_SAMPLES: readonly string[] = [
  'SOURCE@1.00/A',
  'ROUTER@1.77/C',
  'FACTORY@2.00/D',
];

/**
 * Read the slate's geometry and the sampled digests back in ONE evaluate, after the
 * board's single readiness marker. One round trip rather than 135, because a per-cell
 * locator round trip would make this spec slower than the board it measures.
 */
async function readSlate(page: Page): Promise<SlateReadout> {
  await page.locator('#art-board-readout[data-board-ready="1"]').waitFor({ state: 'attached' });
  return page.evaluate((samples) => {
    const digests: Record<string, string> = {};
    for (const el of document.querySelectorAll('[data-slate-row] [data-cell]')) {
      const id = `${el.getAttribute('data-subject')}@${el.getAttribute('data-zoom')}/${el.getAttribute('data-direction')}`;
      const canvas = el.querySelector('canvas');
      if (canvas === null || !samples.includes(id)) continue;
      const g = canvas.getContext('2d', { willReadFrequently: true });
      if (g === null) throw new Error(`cell ${id} canvas has no 2d context`);
      const { data } = g.getImageData(0, 0, canvas.width, canvas.height);
      let hash = 0x811c9dc5;
      for (let i = 0; i < data.length; i++) {
        hash ^= data[i] as number;
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      digests[id] = hash.toString(16).padStart(8, '0');
    }

    const rows = [...document.querySelectorAll('[data-slate-row]')].map((rowEl) => ({
      row: rowEl.getAttribute('data-slate-row') as string,
      cells: [...rowEl.querySelectorAll('[data-cell]')].map((el) => {
        // getBoundingClientRect, NEVER offsetWidth: offsetWidth is rounded to an
        // integer and would hide a sub-pixel divergence between two loads.
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const canvas = el.querySelector('canvas');
        return {
          direction: el.getAttribute('data-direction') as string,
          box: [
            r.width,
            r.height,
            cs.backgroundColor,
            cs.paddingTop,
            cs.paddingRight,
            cs.paddingBottom,
            cs.paddingLeft,
            cs.borderTopWidth,
            cs.borderRightWidth,
            cs.borderBottomWidth,
            cs.borderLeftWidth,
            cs.borderTopStyle,
            cs.borderTopColor,
          ].join('|'),
          canvas: canvas === null ? 'none' : `${canvas.width}x${canvas.height}`,
        };
      }),
    }));

    return { rows, digests };
  }, DIGEST_SAMPLES as unknown as string[]);
}

/** One context per test, DPR pinned so the backing store never varies with the host. */
async function openBoard(
  // `Browser`, imported, rather than dug out of `typeof test` with
  // `Parameters<Parameters<typeof test>[1]>[0]`. That indirection was silently broken:
  // `test`'s second parameter can be a `TestDetails` object under Playwright's
  // three-argument overload, `Parameters<TestDetails>` does not typecheck, and the
  // whole annotation collapsed to `never`.
  browser: Browser,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto('/art-board.html');
  return { page, close: () => ctx.close() };
}

test('art board: a second load reproduces identical geometry and identical pixels', async ({
  browser,
}) => {
  const { page, close } = await openBoard(browser);
  try {
    // Determinism of the whole 135-cell render-extract-destroy loop, not just of one
    // cell. The board builds from committed text through a fixed pipeline with no
    // clock, no RNG and no ticker, so two loads must agree - and if they do not, every
    // comparison on this board is comparing noise as well as artwork.
    const first = await readSlate(page);
    await page.reload();
    const second = await readSlate(page);

    expect(
      second.rows.map((r) => `${r.row}: ${r.cells.map((c) => `${c.box}~${c.canvas}`).join(' ')}`),
      'the whole 27 x 5 cell-geometry matrix is identical across loads',
    ).toEqual(first.rows.map((r) => `${r.row}: ${r.cells.map((c) => `${c.box}~${c.canvas}`).join(' ')}`));

    expect(
      Object.keys(second.digests).sort(),
      'the three sampled cells (a 1x1, a 2x3 and a 3x3) were found on both loads',
    ).toEqual([...DIGEST_SAMPLES].sort());

    expect(
      second.digests,
      'the extracted pixel bytes of the sampled cells are identical across loads',
    ).toEqual(first.digests);
  } finally {
    await close();
  }
});

/* ==================================================================== *
 * Nothing on the board hides anything
 *
 * A toggle or a collapsed element means a reader doesn't look at what is behind it, so
 * the board shows every candidate, channel and subject at once. Measured on the live
 * page rather than grepped out of the source.
 * ==================================================================== */

interface HiddenReadout {
  /** `<details>` elements anywhere under the board root. Must be zero. */
  readonly detailsCount: number;
  /** Ids of every element under the board root computing to `display: none`. */
  readonly hiddenIds: readonly string[];
}

/** Read what the board hides, in one evaluate, after the board's single marker. */
async function readHidden(page: Page): Promise<HiddenReadout> {
  await page.locator('#art-board-readout[data-board-ready="1"]').waitFor({ state: 'attached' });
  return page.evaluate(() => {
    const root = document.getElementById('art-board-root') as HTMLElement;
    const hiddenIds: string[] = [];
    for (const el of root.querySelectorAll('*')) {
      if (getComputedStyle(el).display === 'none') {
        hiddenIds.push(el.id === '' ? `<${el.tagName.toLowerCase()}> with no id` : el.id);
      }
    }
    return { detailsCount: root.querySelectorAll('details').length, hiddenIds };
  });
}

test('art board: nothing on the board hides anything', async ({ browser }) => {
  const { page, close } = await openBoard(browser);
  try {
    const panel = await readHidden(page);

    // N10, rendered half. D-07 forbids the CVD toggle BY NAME, because a toggle means
    // it does not get looked at; this is the general form of that rule, measured on the
    // live page rather than grepped out of the source.
    expect(panel.detailsCount, 'no collapsible element exists anywhere on the board').toBe(0);

    expect(
      panel.hiddenIds,
      'the ONLY element on the board computing to display:none is the readiness marker, which is ' +
        'an out-of-flow data attribute rather than content - anything else hidden is a candidate, ' +
        'a channel or a subject a reader never sees',
    ).toEqual(['art-board-readout']);
  } finally {
    await close();
  }
});

/* ==================================================================== *
 * The neutrality gate, rendered half (BOARD-02, D-14 as widened by D-17,
 * plan 57-09)
 *
 * D-14 makes "the board advocates nothing" machine-checkable AS PROSE, and D-17
 * widens the token list because a neutrality gate that can be walked around with a
 * synonym is not a gate. This block and `e2e/mark-sheet.spec.ts` carry the token list.
 *
 * WHY `innerText` AND NOT `textContent`. `textContent` includes text inside
 * `display:none` nodes. N10 forbids those anyway - the board's only hidden element is
 * the readiness marker, and a separate test asserts exactly that - so on a clean tree
 * the two agree. `innerText` is nevertheless the honest choice, because it is what a
 * reader actually SEES, and what a reader sees is what D-14 is about.
 *
 * WHY THE SCAN IS SCOPED TO THE RENDERED TEXT AND NOT TO SOURCE. Measured on this
 * tree, a source-scoped scan over `src/spike/artBoard*` returns 21 hits and every one
 * is legitimate: `export default`, a `switch` `default:` arm, Pixi's own
 * `defaultAnchor`, and eleven occurrences inside the board modules' own docblocks
 * where the words appear as prose ABOUT the rule rather than as a violation of it. A
 * scan that is permanently red gets weakened into uselessness, so this one is scoped
 * to the only surface the rule is actually about.
 *
 * THE NON-VACUITY HALF IS NOT OPTIONAL. A token scan over an empty string reports
 * zero hits and passes. The captured text is therefore asserted to be longer than a
 * stated floor, so an empty or unbuilt board FAILS here rather than returning the
 * cleanest neutrality result on record.
 *
 * AND THE SATURATION CHECK REPLACES N6's HEX LIST. N6 as specified asserts that the
 * five `LOCKED_SKIN` accent hexes are absent from the board's CSS - which an
 * arbitrary chroma (`#ff0000`, `red`, an `hsl()`) passes while violating the stated
 * claim that the only saturated colour a reader sees belongs to the artwork. The
 * check below reads every colour the board's CHROME actually resolves to and asserts
 * its chroma, so the assertion is now as strong as the prose. 57-RESEARCH F8.4
 * recorded this as a known gap; it is closed here.
 * ==================================================================== */

/**
 * D-14's five, widened by D-17's eight. Thirteen, lower-case, matched by SUBSTRING so
 * `preferred` and `defaulted` are caught.
 *
 * Written as literals rather than imported, deliberately: each copy of the list is
 * meant to be readable on its own. A drift between this list and `e2e/mark-sheet.spec.ts`'s IS a finding.
 */
const BANNED_TOKENS: readonly string[] = [
  'recommend',
  'we suggest',
  'best option',
  'prefer',
  'default',
  'winner',
  'strongest',
  'should',
  'obviously',
  'pick',
  'clearly',
  'the right',
  'the obvious',
];

/**
 * The non-vacuity floor for the token scan. An empty scan is a FAILURE.
 *
 * 500 is a floor, not a measurement. MEASURED on a clean tree the board renders
 * **10 271 characters** - the four-line standing header, 27 slate row labels, 32 cost
 * cells, 25 channel labels and four lane rows - so the floor sits at about 5% of the
 * real corpus and is nowhere near it. Anything that collapses the board below this has
 * broken, and a scan over the wreckage must not report a clean result.
 */
const MIN_BOARD_TEXT_CHARS = 500;

/**
 * The chroma ceiling for the board's own chrome, as `max(r,g,b) - min(r,g,b)` on the
 * 0-255 byte scale.
 *
 * 32 is chosen from a 5x gap rather than tuned. `LOCKED_SKIN`'s ramp is a COOL neutral
 * grey-steel, not a pure grey, so its own steps carry real chroma: `#1b1f27` is 12,
 * `#565f70` is 26 and `#b0bacb` is 27 - the ramp tops out at 27. The five accents this
 * check exists to exclude sit at 159 (`#34d399`), 160 (`#f0506e`), 171 (`#ffb454`),
 * 176 (`#4fa8ff`) and 177 (`#4ee0ff`), and a bare `#ff0000` is 255. Any threshold in
 * 28..158 gives the identical answer on every colour either side, which is what makes
 * the number uninteresting rather than load-bearing.
 */
const MAX_CHROME_CHROMA = 32;

/**
 * The non-vacuity floor for the saturation walk, in colour observations.
 *
 * The walk resolves eight colour properties over every non-artwork element under
 * `#art-board-root`. MEASURED on a clean tree it makes **5 416 observations**, so the
 * floor sits at about 9% of the real corpus. A walk that finds almost nothing has lost
 * its corpus - a renamed root, an early `continue`, a selector that stopped matching -
 * and must fail rather than report zero saturated colours over zero colours.
 */
const MIN_CHROME_OBSERVATIONS = 500;

interface NeutralityReadout {
  /** `#art-board-root`'s rendered text length. The non-vacuity half. */
  readonly textLength: number;
  /** Every banned token present, with the surrounding text as a locator. */
  readonly tokenHits: readonly string[];
  /** Non-artwork elements walked. */
  readonly elements: number;
  /** Colour observations made over those elements. The non-vacuity half. */
  readonly observations: number;
  /** The highest chroma observed anywhere on the chrome. Diagnostic. */
  readonly maxChroma: number;
  /** Every observation above the ceiling, named. */
  readonly saturated: readonly string[];
  /** Every colour string the parser did not understand. A check that cannot run FAILS. */
  readonly unparsed: readonly string[];
}

/**
 * Read both neutrality properties off the settled board in one pass.
 *
 * ATTACHED, not visible, for the same reason every other reader in this file waits
 * that way: the readiness marker is an out-of-flow `display:none` data attribute.
 */
async function readNeutrality(page: Page): Promise<NeutralityReadout> {
  await page.locator('#art-board-readout[data-board-ready="1"]').waitFor({ state: 'attached' });
  return page.evaluate(
    ({ tokens, ceiling }) => {
      const root = document.getElementById('art-board-root');
      if (root === null) {
        throw new Error('#art-board-root is absent - the token scan has no corpus to read');
      }

      // --- the token scan ---------------------------------------------------
      const text = (root as HTMLElement).innerText.toLowerCase();
      const tokenHits: string[] = [];
      for (const token of tokens) {
        let from = 0;
        for (;;) {
          const at = text.indexOf(token, from);
          if (at === -1) break;
          // Report the token AND its context, so a red gate is a rewording job
          // rather than a hunt through a 27-row board.
          tokenHits.push(`"${token}" @${at}: ...${text.slice(Math.max(0, at - 40), at + 40)}...`);
          from = at + token.length;
        }
      }

      // --- the saturation walk ---------------------------------------------
      // CHROME ONLY. The cell canvases are the ARTWORK, and the artwork is the one
      // thing on this page that is allowed to be saturated - excluding them is the
      // whole content of the rule, not a convenience.
      const PROPS = [
        'color',
        'backgroundColor',
        'borderTopColor',
        'borderRightColor',
        'borderBottomColor',
        'borderLeftColor',
        'outlineColor',
        'textDecorationColor',
      ] as const;

      const saturated: string[] = [];
      const unparsed: string[] = [];
      let elements = 0;
      let observations = 0;
      let maxChroma = 0;

      const describe = (el: Element): string => {
        const id = el.id === '' ? '' : `#${el.id}`;
        const row = el.getAttribute('data-slate-row') ?? el.getAttribute('data-lane-row') ?? '';
        const dir = el.getAttribute('data-direction') ?? '';
        const label = `${el.tagName.toLowerCase()}${id}${row === '' ? '' : `[${row}]`}${
          dir === '' ? '' : `[${dir}]`
        }`;
        return label;
      };

      for (const el of [root, ...root.querySelectorAll('*')]) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'canvas' || tag === 'img' || tag === 'svg') continue;
        elements++;
        const cs = getComputedStyle(el);
        for (const prop of PROPS) {
          const value = cs[prop] as string;
          if (value === '' || value === 'none' || value === 'transparent') continue;
          if (!value.startsWith('rgb')) {
            // A colour format this parser does not understand is NOT skipped: a
            // check that cannot run fails rather than passing over what it could
            // not read.
            unparsed.push(`${describe(el)} ${prop}=${value}`);
            continue;
          }
          const nums = value.match(/[\d.]+/g);
          if (nums === null || nums.length < 3) {
            unparsed.push(`${describe(el)} ${prop}=${value}`);
            continue;
          }
          const alpha = nums.length > 3 ? Number(nums[3]) : 1;
          if (alpha === 0) continue;
          const r = Number(nums[0]);
          const g = Number(nums[1]);
          const b = Number(nums[2]);
          const chroma = Math.max(r, g, b) - Math.min(r, g, b);
          observations++;
          if (chroma > maxChroma) maxChroma = chroma;
          if (chroma > ceiling) {
            saturated.push(`${describe(el)} ${prop}=${value} chroma=${chroma}`);
          }
        }
      }

      return {
        textLength: text.length,
        tokenHits,
        elements,
        observations,
        maxChroma,
        saturated,
        unparsed,
      };
    },
    { tokens: BANNED_TOKENS as unknown as string[], ceiling: MAX_CHROME_CHROMA },
  );
}

test('art board: neutrality-tokens - no advocacy token appears in the rendered text', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const { page, close } = await openBoard(browser);
  try {
    const neutrality = await readNeutrality(page);

    // THE NON-VACUITY HALF, FIRST. A scan over an empty corpus reports zero hits and
    // would otherwise be the cleanest result this gate can produce.
    expect(
      neutrality.textLength,
      'the board rendered real text for the scan to run over - an empty scan is a FAILURE, ' +
        'never a vacuous pass',
    ).toBeGreaterThan(MIN_BOARD_TEXT_CHARS);

    // Report-all, never first-fail: every token that hit, with its context, so the
    // resolution is a rewording of the copy rather than a hunt. And the resolution is
    // never to shorten BANNED_TOKENS - that is the documented failure mode.
    expect(
      neutrality.tokenHits,
      'no advocacy token from D-14 as widened by D-17 appears anywhere in the text a reader sees',
    ).toEqual([]);

    await test.step('art board: neutrality - the board chrome is achromatic by saturation, not by hex list', async () => {
      // A colour the parser could not read is a check that could not run. It fails.
      expect(
        neutrality.unparsed,
        'every colour the board resolves was parseable - an unreadable colour format is a check ' +
          'that could not run, and a check that cannot run fails rather than skipping',
      ).toEqual([]);

      // The non-vacuity half of THIS check: a walk that lost its corpus reports zero
      // saturated colours over zero colours.
      expect(
        neutrality.observations,
        'the saturation walk actually resolved colours off the live board',
      ).toBeGreaterThan(MIN_CHROME_OBSERVATIONS);

      // N6, in its strong form. The five-accent hex list this replaces would pass on a
      // bare #ff0000; a chroma assertion cannot.
      expect(
        neutrality.saturated,
        `every colour on the board's own chrome is within ${MAX_CHROME_CHROMA} of neutral - the ` +
          'only saturated colour a reader sees belongs to the artwork',
      ).toEqual([]);
    });
  } finally {
    await close();
  }
});
