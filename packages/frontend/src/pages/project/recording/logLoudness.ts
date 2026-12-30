import { pageLog } from '../../../log/pageLog.js';
import { type LoudnessWord } from './afterTake/takeWord.js';

export type LoudnessAnswer = 'fix' | 'calibrate' | 'close';

export const logLoudness = (
  when: 'after a take' | 'while singing',
  word: LoudnessWord,
  answer?: LoudnessAnswer,
): void => {
  const { kind, offsetDb } = word;
  pageLog.write(
    `loudness ${when}: ${kind}, ${offsetDb.toFixed(1)} dB beside its goal, ${answer ?? 'said'}`,
  );
};
