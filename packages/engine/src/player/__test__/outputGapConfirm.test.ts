import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputGap } from '../outputGap.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const setup = () => {
  let stand: number | undefined = 1;
  let revision = 0;
  let lineRevision = 0;
  let lineFrame = -1;
  let rate = 1;
  let heardFrame = 0;
  let rawFrame = 0;
  const asked: number[] = [];
  const events: unknown[] = [];
  type Options = Parameters<typeof createOutputGap>[0];
  const gap = createOutputGap({
    sampleRate: 48000,
    outputClock: fake<Options['outputClock']>({
      readStand: () => stand,
      read: () => ({
        clockOffset:
          -(performance.timeOrigin + performance.now()) / 1000 +
          rawFrame / 48000,
      }),
    }),
    outputDelay: fake<Options['outputDelay']>({
      readOffset: () =>
        -(performance.timeOrigin + performance.now()) / 1000 +
        heardFrame / 48000,
    }),
    playhead: fake<Options['playhead']>({
      followGap: events.push.bind(events),
      read: () => ({ outputFrame: lineFrame, rate, revision: lineRevision }),
    }),
    onSoundGap: () => undefined,
    readRevision: () => revision,
    verifyResume: asked.push.bind(asked),
  });
  return {
    gap,
    asked,
    events,
    setStand: (value: number | undefined) => {
      stand = value;
    },
    setRevision: (value: number) => {
      revision = value;
    },
    setLine: (frame: number, nextRate = 1, nextRevision = revision) => {
      lineFrame = frame;
      rate = nextRate;
      lineRevision = nextRevision;
    },
    setHeard: (frame: number) => {
      heardFrame = frame;
    },
    setRaw: (frame: number) => {
      rawFrame = frame;
    },
  };
};

describe('confirming resumed output', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([-4800, 0, 4800])(
    'uses the corrected clock with a %i-frame output adjustment',
    (adjustment) => {
      const s = setup();
      s.gap.follow();
      s.setStand(undefined);
      s.gap.follow();
      s.gap.confirm(s.asked[0], 10000);
      s.setLine(10000);
      s.setRaw(9999 + adjustment);
      s.setHeard(9999);
      s.gap.follow();
      expect(s.events).toHaveLength(1);
      s.setRaw(10001 + adjustment);
      s.setHeard(10001);
      s.gap.follow();
      expect(s.events).toHaveLength(2);
    },
  );

  it('does not request confirmation without a known stand', () => {
    const s = setup();
    s.setStand(undefined);
    s.gap.follow();
    expect(s.asked).toEqual([]);
    expect(s.events).toEqual([]);
  });

  it('waits for the calibrated heard frame and a moving line of the current revision', () => {
    const s = setup();
    s.gap.follow();
    s.setStand(undefined);
    s.gap.follow();
    s.gap.confirm(s.asked[0], 4800);
    s.setLine(4800, 1);
    s.setHeard(4799);
    s.gap.follow();
    expect(s.events).toHaveLength(1);
    s.setHeard(4801);
    s.setLine(4800, 0);
    s.gap.follow();
    expect(s.events).toHaveLength(1);
    s.setRevision(1);
    s.gap.follow();
    s.gap.confirm(s.asked[1], 4800);
    s.setLine(4800, 1, 0);
    s.gap.follow();
    expect(s.events).toHaveLength(1);
    s.setLine(4800, 1, 1);
    s.gap.follow();
    expect(s.events).toHaveLength(2);
  });

  it('settles a stand that is over without a confirmation', () => {
    const s = setup();
    s.gap.follow();
    s.gap.settle();
    expect(s.events).toHaveLength(1);
    s.setStand(undefined);
    s.gap.settle();
    expect(s.events).toHaveLength(2);
    expect(s.events[1]).toHaveProperty('offsetAfter');
    s.gap.follow();
    expect(s.asked).toEqual([]);
    expect(s.events).toHaveLength(2);
  });

  it.each(['seek', 'stop', 'another stand'] as const)(
    'ignores an old response after %s',
    (change) => {
      const s = setup();
      s.gap.follow();
      s.setStand(undefined);
      s.gap.follow();
      const [old] = s.asked;
      if (change === 'seek') s.setRevision(1);
      if (change === 'stop') s.gap.cancel();
      if (change === 'another stand') {
        s.setStand(2);
        s.gap.follow();
        s.setStand(undefined);
      }
      s.gap.follow();
      expect(s.asked).toHaveLength(2);
      s.setLine(1);
      s.gap.confirm(old, 0);
      s.gap.follow();
      expect(s.events).toHaveLength(1);
      s.gap.confirm(s.asked[1], 0);
      s.gap.follow();
      expect(s.events).toHaveLength(2);
    },
  );
});
