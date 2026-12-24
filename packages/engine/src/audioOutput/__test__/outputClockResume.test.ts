import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineOutputClock } from '../outputClock.js';
import {
  createFakeContext,
  expectHeard,
  heardDelay,
  resumeMs,
  suspendMs,
} from './fakeOutputContext.js';

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
      'performance',
    ],
  });
  vi.advanceTimersByTime(1000);
});

afterEach(() => {
  vi.useRealTimers();
});

const standMs = 900;
const caughtUpSeconds = 0.87;
const timestampDelay = 0.03;
const renderedAheadSeconds = 0.1;

const resumeStanding = async () => {
  const fakeContext = createFakeContext();
  fakeContext.report((currentTime) => currentTime - timestampDelay);
  const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
  await vi.advanceTimersByTimeAsync(3000);
  clock.setActive(false);
  await vi.advanceTimersByTimeAsync(30000 + suspendMs);
  expect(fakeContext.context.state).toBe('suspended');
  clock.setActive(true);
  fakeContext.stand();
  const waking = clock.wake();
  await vi.advanceTimersByTimeAsync(resumeMs);
  await waking;
  return { fakeContext, clock };
};

const startRendering = (fakeContext: ReturnType<typeof createFakeContext>) => {
  fakeContext.move();
  fakeContext.lose(-caughtUpSeconds);
};

describe('engine output clock right after a rest resumes', () => {
  it('gives the heard time as soon as the output renders after standing almost a second past the resume', async () => {
    const { fakeContext, clock } = await resumeStanding();
    await vi.advanceTimersByTimeAsync(standMs);
    startRendering(fakeContext);
    await vi.advanceTimersByTimeAsync(100);
    expectHeard(fakeContext, clock.read(), timestampDelay);
  });

  it('settles only once the output renders after a resume, so a take places nothing by a standing time', async () => {
    const { fakeContext, clock } = await resumeStanding();
    let settled = false;
    void clock.whenSettled().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(standMs);
    expect(settled).toBe(false);
    startRendering(fakeContext);
    await vi.advanceTimersByTimeAsync(25);
    expect(settled).toBe(true);
    expectHeard(fakeContext, clock.read(), timestampDelay);
  });

  it('settles anyway when the output does not render 5 s after the resume, so a dead output holds nothing for good', async () => {
    const { clock } = await resumeStanding();
    let settled = false;
    void clock.whenSettled().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(4990);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(settled).toBe(true);
  });

  it('hears within a millisecond once its output plays after a rest, though currentTime ran 100 ms ahead of the wall and stood while its timestamps moved', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    expect(fakeContext.context.state).toBe('suspended');
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    fakeContext.lose(-renderedAheadSeconds);
    fakeContext.stand('moves');
    await vi.advanceTimersByTimeAsync(renderedAheadSeconds * 1000);
    fakeContext.move();
    for (let step = 0; step < 12; step += 1) {
      await vi.advanceTimersByTimeAsync(250);
      expectHeard(fakeContext, clock.read(), heardDelay);
    }
  });

  it('runs on when a Play wakes it before an earlier wake is done, and rests when nothing plays', async () => {
    const fakeContext = createFakeContext();
    fakeContext.suspend();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(3000);
    const suspend = vi.spyOn(fakeContext.context, 'suspend');
    const waking = Promise.all([clock.wake(), clock.wake()]);
    await vi.advanceTimersByTimeAsync(resumeMs + 10);
    await waking;
    expect(fakeContext.context.state).toBe('running');
    expect(suspend).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000 + suspendMs);
    expect(fakeContext.context.state).toBe('suspended');
  });

  it('does not suspend and resume again when a Play wakes it twice before the state event, while its time stands where it was last seen', async () => {
    const fakeContext = createFakeContext();
    fakeContext.deferStateEvents();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(28000);
    fakeContext.stand();
    await vi.advanceTimersByTimeAsync(2000 + suspendMs);
    expect(fakeContext.context.state).toBe('suspended');
    await vi.advanceTimersByTimeAsync(15000);

    const suspend = vi.spyOn(fakeContext.context, 'suspend');
    clock.setActive(true);
    const waking = clock.wake().then(async () => clock.wake());
    await vi.advanceTimersByTimeAsync(resumeMs + suspendMs + resumeMs + 10);
    await waking;
    fakeContext.move();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fakeContext.context.state).toBe('running');
    expect(suspend).not.toHaveBeenCalled();
  });
});
