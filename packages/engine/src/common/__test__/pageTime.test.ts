import { describe, expect, it } from 'vitest';
import { createPageTime } from '../pageTime.worker.js';

const pageAheadMs = 90_000;

type Exchange = { there: number; back: number };

const quick: Exchange = { there: 0.1, back: 0.1 };

const learn = async (exchanges: Exchange[]) => {
  let workerMs = 500;
  const asked: number[] = [];
  const time = createPageTime(
    () => workerMs,
    (askedAt) => {
      asked.push(askedAt);
    },
  );
  let known = false;
  const whenKnown = time.whenKnown().then(() => {
    known = true;
  });
  for (const askedAt of asked) {
    const { there, back } = exchanges[asked.length - 1] ?? {
      there: 4,
      back: 0,
    };
    const answer = { askedAt, pageMs: workerMs + there + pageAheadMs };
    workerMs += there + back;
    expect(known).toBe(false);
    time.tell(answer);
  }
  await whenKnown;
  return { time, workerNow: () => workerMs };
};

describe('the time of the page in a worker', () => {
  it('is told by the quickest answer', async () => {
    const { time, workerNow } = await learn([
      { there: 900, back: 3 },
      { there: 2, back: 40 },
      quick,
    ]);
    expect(time.now() - workerNow()).toBeCloseTo(pageAheadMs, 6);
  });

  it('is given for any moment of the worker', async () => {
    const { time } = await learn([quick]);
    expect(time.of(120)).toBeCloseTo(120 + pageAheadMs, 6);
  });
});
