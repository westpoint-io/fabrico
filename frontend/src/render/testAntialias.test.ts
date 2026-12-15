import { afterEach, describe, expect, it, vi } from 'vitest';

import { antialiasForBoot } from './testAntialias.ts';

// testAntialias.test.ts - the board boots antialiased, and only the dev server can turn it off.
//
// `antialiasForBoot` decides the `antialias` option the board's WebGL context is created
// with. It may answer false only when `import.meta.env.DEV` is true AND the page URL names
// the off flag. `vi.stubEnv` sets `import.meta.env.DEV` for one test; `vite build` folds the
// same value to false, which is what the last test stands in for. The bundle check
// (`scripts/check-test-aa-switch-absent.sh`) proves the folded build carries no flag.

describe('antialiasForBoot', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('boots antialiased in the dev server when the URL carries no flag', () => {
    vi.stubEnv('DEV', true);
    expect(antialiasForBoot('')).toBe(true);
    expect(antialiasForBoot('?other=1')).toBe(true);
  });

  it('turns antialiasing off in the dev server when the URL carries the off flag', () => {
    vi.stubEnv('DEV', true);
    expect(antialiasForBoot('?fab-test-no-antialias')).toBe(false);
  });

  it('counts the off flag by its presence, wherever it sits and whatever value it has', () => {
    vi.stubEnv('DEV', true);
    expect(antialiasForBoot('?a=1&fab-test-no-antialias=0')).toBe(false);
  });

  it('keeps antialiasing on outside the dev server even when the URL carries the off flag', () => {
    vi.stubEnv('DEV', false);
    expect(antialiasForBoot('?fab-test-no-antialias')).toBe(true);
  });
});
