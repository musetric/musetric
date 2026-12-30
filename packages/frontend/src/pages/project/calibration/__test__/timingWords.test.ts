import { type TFunction } from 'i18next';
import { describe, expect, it, vi } from 'vitest';
import { getTimingHandle } from '../timingHandle.js';
import { describeTiming, type TimingSetup } from '../timingWords.js';
import { type TimingFlow } from '../useTimingFlow.js';

vi.mock('../../../../engine/engine.js', () => ({ engine: {} }));
vi.mock('../useTimingFlow.js', () => ({ mostDelayMs: 600 }));

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const t = ((key: string) => key) as TFunction;
// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const setup: TimingSetup = { device: 'phone', place: 'headphones' };

const describeFlow = (flow: Partial<TimingFlow>) => {
  const shown = fake<TimingFlow>({
    scene: 'ask',
    broken: false,
    delay: { valueMs: 10 },
    hand: false,
    arriving: false,
    ...flow,
  });
  return {
    words: describeTiming(t, { flow: shown, setup, heard: false }),
    handle: getTimingHandle(t, shown, false),
  };
};

describe('the window of the timing after a device changed', () => {
  it('shows no number and asks to calibrate again', () => {
    const { words, handle } = describeFlow({
      broken: true,
      delay: { valueMs: 0 },
    });
    expect(words).toEqual({
      text: 'pages.project.calibration.broken',
      tone: 'wrong',
    });
    expect(handle).toMatchObject({ text: '\u2013', value: 0, met: false });
    expect(handle.scale.mark).toBeUndefined();
  });

  it('shows the number in use when nothing was broken', () => {
    const { words, handle } = describeFlow({});
    expect(words.tone).toBe('calm');
    expect(handle.text).toBe('10');
  });
});
