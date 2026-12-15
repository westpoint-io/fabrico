// mark-sheet.spec.ts - the neutrality check on the mark comparison sheet (MARK-01).
//
// The sheet was a one-phase artefact for a human vote, and the vote is done. One check stays,
// because the style bible names its token list as one that survives: no advocacy token appears
// in the text a reader sees, over a corpus large enough that an empty scan fails.
//
// THE DEVICE PIXEL RATIO IS PINNED IN THE CONTEXT, not inherited from the host display
// density, as `art-board.spec.ts` and `dpr-crispness.spec.ts` both do.
//
// NO SNAPSHOT BASELINE, DELIBERATELY. Everything worth asserting about this page is
// structural. `markSheet.test.ts` rebuilds the sheet in memory and compares it byte for byte
// with the committed file, so a drawing edited after the build still goes red there.
//
// THIS FILE IS TYPECHECKED. `frontend/tsconfig.json` includes `e2e`.

import { expect, test, type Browser, type Page } from './support/mockTest';

/* ==================================================================== *
 * The sheet's own contract, mirrored as literals
 * ==================================================================== */

/**
 * D-14's five advocacy tokens, widened by D-17's eight. Thirteen, lower-case, matched by
 * SUBSTRING so `preferred` and `defaulted` are caught too.
 *
 * Mirrored as literals from the art board spec's own list rather than imported, for the
 * same reason that file states: each copy of the list is meant to be readable on its own, and a
 * drift between this list and that one IS a finding.
 *
 * THE RESOLUTION OF A RED SCAN IS ALWAYS A REWORDING OF THE SHEET COPY AND NEVER A SHORTENING
 * OF THIS LIST. That is the documented failure mode, and on this sheet it matters more than
 * anywhere else in the tree: the vote is the reviewer's, and a nudge in the copy corrupts it.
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
 * The non-vacuity floor for the token scan. AN EMPTY SCAN IS A FAILURE.
 *
 * 900 is a floor, not a measurement. MEASURED on a clean tree the sheet renders **12 950
 * characters** of body text - the masthead and its four rule statements, forty column headers
 * and verdict chips, seventy tile captions, five findings repeated across three 16px sections,
 * the monochrome loss lines, the eight-row craft table and its fourteen why-clauses - so the
 * floor sits at about 7% of the real corpus and is nowhere near it. Anything that collapses the
 * sheet below this has broken, and a scan over the wreckage must not report a clean result.
 *
 * Following the `MIN_BOARD_TEXT_CHARS` idiom in `e2e/art-board.spec.ts`.
 */
const MIN_SHEET_TEXT_CHARS = 900;

/* ==================================================================== *
 * The harness
 * ==================================================================== */

interface OpenSheet {
  page: Page;
  close: () => Promise<void>;
}

/**
 * Open the sheet with the device pixel ratio PINNED at 1.
 *
 * The page prints its own live `devicePixelRatio` for a human reader, because that is a
 * property of the reader's browser and desktop scaling rather than of the page. Here it is
 * pinned, so `16px, 1:1 - this is what you get` is a claim the test can hold the page to.
 */
async function openSheet(browser: Browser): Promise<OpenSheet> {
  const context = await browser.newContext({ deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto('/mark-sheet.html');
  await page.locator('#masthead').waitFor({ state: 'attached' });
  return { page, close: async (): Promise<void> => context.close() };
}

/* ==================================================================== *
 * Neutrality
 * ==================================================================== */

interface NeutralityReadout {
  textLength: number;
  tokenHits: string[];
}

async function readNeutrality(page: Page): Promise<NeutralityReadout> {
  return page.evaluate((tokens) => {
    const text = document.body.innerText.toLowerCase();
    const tokenHits: string[] = [];
    for (const token of tokens) {
      let from = 0;
      for (;;) {
        const at = text.indexOf(token, from);
        if (at === -1) break;
        // Report the token AND its context, so a red gate is a rewording job rather than a hunt
        // through seventy tiles.
        tokenHits.push(`"${token}" @${at}: ...${text.slice(Math.max(0, at - 40), at + 40)}...`);
        from = at + token.length;
      }
    }
    return { textLength: text.length, tokenHits };
  }, BANNED_TOKENS as string[]);
}

test('mark sheet: neutrality - no advocacy token appears in the rendered text', async ({
  browser,
}) => {
  const { page, close } = await openSheet(browser);
  try {
    const neutrality = await readNeutrality(page);

    // THE NON-VACUITY HALF, FIRST. A scan over an empty corpus reports zero hits and would
    // otherwise be the cleanest result this gate can produce.
    expect(
      neutrality.textLength,
      'the sheet rendered real text for the scan to run over - an empty scan is a FAILURE, never ' +
        'a vacuous pass',
    ).toBeGreaterThan(MIN_SHEET_TEXT_CHARS);

    // Report-all, never first-fail. And the resolution is a rewording of the sheet copy: the
    // sheet describes and measures, it does not recommend, and the vote is the reviewer's.
    expect(
      neutrality.tokenHits,
      'no advocacy token from D-14 as widened by D-17 appears anywhere in the text a reader sees',
    ).toEqual([]);
  } finally {
    await close();
  }
});
