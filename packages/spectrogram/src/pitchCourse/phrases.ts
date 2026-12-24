import { pitchStepSeconds } from '../pitchLine.js';

const phraseGapSteps = 35;

export type Phrase = {
  from: number;
  to: number;
};

export const findPhrases = (line: readonly number[]): Phrase[] => {
  const phrases: Phrase[] = [];
  let first: number | undefined = undefined;
  let last = 0;
  const close = () => {
    if (first !== undefined) {
      phrases.push({
        from: first * pitchStepSeconds,
        to: (last + 1) * pitchStepSeconds,
      });
    }
  };
  line.forEach((cents, step) => {
    if (cents <= 0) return;
    if (first === undefined || step - last > phraseGapSteps) {
      close();
      first = step;
    }
    last = step;
  });
  close();
  return phrases;
};
