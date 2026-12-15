import { mockCoverageOptions } from './mockTest';

// mockCoverageTeardown.ts - writes the mock suite coverage report at the end of a run. Both mock
// configs name it as `globalTeardown` only when FABRICO_MOCK_COVERAGE is set, and it returns at
// once without the variable. The reading is local: CI never sets the variable.
export default async function mockCoverageTeardown(): Promise<void> {
  const label = process.env.FABRICO_MOCK_COVERAGE;
  if (!label) return;
  const { MCR } = await import('monocart-coverage-reports');
  await MCR(mockCoverageOptions(label)).generate();
}
