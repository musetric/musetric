import { type PageHooks } from './hooks.js';

const toleranceDb = 0.01;

export type OutputMode = 'silent' | 'aloud';

const gainsDb: Record<OutputMode, number> = {
  silent: -120,
  aloud: 0,
};

export const setOutput = async (hooks: PageHooks, mode: OutputMode) => {
  const { outputGainDb } = await hooks.measure({ outputGainDb: gainsDb[mode] });
  if (Math.abs(outputGainDb - gainsDb[mode]) > toleranceDb) {
    throw new Error(
      `The output of the page is not ${mode}: the command stops before it plays`,
    );
  }
};
