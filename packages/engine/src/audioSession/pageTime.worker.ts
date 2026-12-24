import { type PageTimeAnswer } from './microphoneReader.cross.js';

const exchangeCount = 8;

export type PageTime = {
  tell: (answer: PageTimeAnswer) => void;
  whenKnown: () => Promise<void>;
  now: () => number;
  of: (workerMs: number) => number;
};

export const createPageTime = (
  now: () => number,
  ask: (askedAt: number) => void,
): PageTime => {
  const known = Promise.withResolvers<void>();
  let left = exchangeCount;
  let quickestMs = Number.POSITIVE_INFINITY;
  let aheadMs = 0;

  return {
    tell: (answer) => {
      const { askedAt, pageMs } = answer;
      const answeredAt = now();
      if (answeredAt - askedAt < quickestMs) {
        quickestMs = answeredAt - askedAt;
        aheadMs = pageMs - (askedAt + answeredAt) / 2;
      }
      left -= 1;
      if (left > 0) {
        ask(now());
      } else {
        known.resolve();
      }
    },
    whenKnown: async () => {
      ask(now());
      await known.promise;
    },
    now: () => now() + aheadMs,
    of: (workerMs) => workerMs + aheadMs,
  };
};
