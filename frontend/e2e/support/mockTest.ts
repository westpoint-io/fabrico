import { test as base } from '@playwright/test';
import { liveCoverageOptions } from '../../e2e-live/support/liveTest';

// mockTest.ts - the shared `test` the mock specs import.
//
// It overrides the built-in `page` fixture. On a plain run it hands the page straight to the test
// and adds nothing. When FABRICO_MOCK_COVERAGE is set, it records JS coverage for the page and adds
// it to a monocart-coverage-reports reading in `coverage-mock/<label>`. That branch is a local
// reading only: CI never sets the variable, the package is loaded with a dynamic import inside the
// branch, and the reading never decides whether a test passes.
//
// Only the coverage stop and add run after the test, inside a try/catch that logs and swallows the
// error, so a crashed page's coverage error never replaces the test's own result.
//
// Because it overrides `page`, a spec that builds its own pages with `browser.newContext` gets no
// coverage for those pages; they are outside the reading.
//
// Everything else from '@playwright/test' is re-exported, so a spec swaps only its import path.
// A module's own export wins over a star re-export, so `test` here is this one.

export * from '@playwright/test';

/** The coverage label for this run ('before', 'after', ...), or undefined for a plain run. */
const COVERAGE_LABEL = process.env.FABRICO_MOCK_COVERAGE;

/**
 * The monocart-coverage-reports options for one mock reading. The entry filter and source path
 * handler are the live suite's, because the mock suite serves the same Vite dev server.
 */
export function mockCoverageOptions(label: string) {
  return {
    ...liveCoverageOptions(label),
    name: `mock suite ${label}`,
    outputDir: `./coverage-mock/${label}`,
  };
}

export const test = base.extend({
  page: async ({ page }, use) => {
    if (COVERAGE_LABEL && !page.isClosed()) {
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
    }
    try {
      await use(page);
    } finally {
      if (COVERAGE_LABEL && !page.isClosed()) {
        try {
          const entries = await page.coverage.stopJSCoverage();
          const { MCR } = await import('monocart-coverage-reports');
          await MCR(mockCoverageOptions(COVERAGE_LABEL)).add(entries);
        } catch (err) {
          console.error(`mock coverage: could not add this page's reading: ${String(err)}`);
        }
      }
    }
  },
});
