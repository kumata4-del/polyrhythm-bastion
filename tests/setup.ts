import fc from 'fast-check';

// `FC_RUNS=5000 npm test` soaks every property that does not set its own run count.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
const runs = Number(env?.FC_RUNS);
if (Number.isFinite(runs) && runs > 0) fc.configureGlobal({ numRuns: runs });
