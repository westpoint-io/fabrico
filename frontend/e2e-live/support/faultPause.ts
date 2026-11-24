import type { Page } from '@playwright/test';
import { addWaitBudget, frameBudgetMs } from '../../e2e/support/frameSampler';
import { pauseAndSettle } from './beltBoard';
import { pollScene, readScene, type SceneFacts } from './oracle';

// faultPause.ts - hold the demo board on a tick where a machine reads FAULTED, through the shipped
// toolbar only: Pause, then Step one tick at a time until the model shows a faulted node.
//
// The demo's Factory throws on about one emit in twenty, and the host paints it FAULTED on the tick
// it throws, even though its fault exit is docked and drains. A capture of a playing board races
// that throw, so the board is paused and stepped instead. Shared by `92-red-means-faulted` (the red
// count on a faulted machine) and the capture set's rings step (the alert ring's first captures).

/** Model state byte for a faulted machine (`protocol/kinds.ts` `state_tag.FAULTED`). */
export const STATE_FAULTED = 2;

/** Steps tried while looking for a FAULTED tick on the paused demo. */
export const FAULT_STEP_BOUND = 400;

type NodeFacts = SceneFacts['nodes'][number];

/**
 * Pause, then Step until the model reads a FAULTED node. Answers the tick and the faulted ids.
 *
 * By default it raises the test's limit by the frames `FAULT_STEP_BOUND` steps can cost at the floor
 * rate. A caller that holds its limit under a ceiling of its own (the capture set) passes
 * `ownBudget: false` and pays for the steps from a measured share instead, since a wait budget that
 * large would lift the limit far past that ceiling while the steps run.
 */
export async function pauseAtFault(
  page: Page,
  opts: { what?: string; ownBudget?: boolean } = {},
): Promise<{ tick: number; faulted: NodeFacts[] }> {
  await pauseAndSettle(page, opts.what ?? 'the cold demo');
  if (opts.ownBudget !== false) addWaitBudget(frameBudgetMs(FAULT_STEP_BOUND * 6), `up to ${FAULT_STEP_BOUND} steps looking for a FAULTED tick`);
  const step = page.getByRole('button', { name: 'Step' });
  for (let i = 0; i < FAULT_STEP_BOUND; i++) {
    const s = await readScene(page);
    const faulted = s.nodes.filter((n) => n.state === STATE_FAULTED);
    if (faulted.length > 0) {
      console.log(`P92-CHROME-18 faulted tick=${s.tick} after ${i} steps nodes=${faulted.map((n) => `${n.id}:${n.kind}`).join(',')}`);
      return { tick: s.tick, faulted };
    }
    await step.click();
    await pollScene(page, (x) => x.tick > s.tick, { message: `one Step advanced the paused demo past tick ${s.tick}` }).toBe(true);
  }
  throw new Error(`no node read FAULTED within ${FAULT_STEP_BOUND} steps of the paused demo`);
}
