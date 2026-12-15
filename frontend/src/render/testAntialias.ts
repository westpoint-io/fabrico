// testAntialias.ts - the board canvas boots antialiased; a dev-only flag turns it off.
//
// WHAT SHIPS. Every built bundle, the desktop app and the docs embed, boots the board's
// WebGL context with antialiasing on, so curves and diagonals draw without a staircase.
//
// WHY THE OFF FLAG EXISTS. The capture set and the real-app walk photograph the board with
// antialiasing off as well as on, so a before and after can sit side by side. WebGL fixes
// antialiasing when the context is created, so there is no way to change it later: the
// value has to be known before `app.init` builds the context, and a URL flag read at boot
// is the simplest way to hand it in.
//
// WHERE IT WORKS. Only in the Vite dev server, which is what the live and capture suites
// run on. `vite build` replaces `import.meta.env.DEV` with `false`, the early return below
// becomes unconditional, and the minifier drops the rest of the function with the flag's
// name. So the shipped app and the docs embed boot with antialiasing on whatever the URL
// says. `scripts/check-test-aa-switch-absent.sh` proves the built bundles carry no flag
// name, and CI runs it on every commit together with a proof that it can still fail.
//
// The flag's name is written once, inline in the guarded line, on purpose: an exported
// constant would survive the build even after this function folds away.

/**
 * The `antialias` option for the board's WebGL context. False only in the dev server and
 * only when `search` (a page's `location.search`) names the off flag; true everywhere
 * else, which includes every shipped build.
 */
export function antialiasForBoot(search: string): boolean {
  if (!import.meta.env.DEV) return true;
  return !new URLSearchParams(search).has('fab-test-no-antialias');
}
