import { describe, expect, it } from 'vitest';
import { clickWave } from '../clickWave.js';
import {
  getTimingPicture,
  mixTimingPictures,
  type TimingMoment,
  type TimingPicture,
} from '../timingStory.js';

const long = 60_000;

const moment: TimingMoment = {
  scene: 'run',
  now: long,
  delaySeconds: 0.2,
  gapSeconds: 0,
  sure: true,
  numberLeft: false,
  meeting: { met: false, seconds: 0 },
  clicks: [],
};

const heard = (lateSeconds: number, faint = false) => ({
  playedAt: 0,
  heardAt: 0,
  lateSeconds,
  faint,
});

const getSwell = (picture: TimingPicture, click: number) =>
  picture.bars.filter((_, index) => clickWave[index].click === click);

const getGrown = (bars: TimingPicture['bars']) =>
  new Set(bars.map((bar) => bar.grown));

describe('the picture of the timing', () => {
  it('lights the swell of a click that has played and leaves the next ones', () => {
    const picture = getTimingPicture({ ...moment, clicks: [{ playedAt: 0 }] });
    expect(getSwell(picture, 0)[0].light).toBe(1);
    expect(getSwell(picture, 1)[0].light).toBeLessThan(0.5);
    expect(getGrown(picture.bars)).toEqual(new Set([0]));
    expect(picture.number).toBe(0);
  });

  it('draws what was heard as late as it was heard, a faint click lower', () => {
    const picture = getTimingPicture({
      ...moment,
      clicks: [heard(0.21), heard(0.23, true), { playedAt: 0 }],
    });
    expect(getSwell(picture, 0)[0]).toMatchObject({
      grown: 1,
      lateSeconds: 0.21,
    });
    const [faint] = getSwell(picture, 1);
    expect(faint.lateSeconds).toBeCloseTo(0.23);
    expect(faint.grown).toBeGreaterThan(0);
    expect(faint.grown).toBeLessThan(1);
    expect(getSwell(picture, 2)[0].grown).toBe(0);
  });

  it('says the middle of the delays while it listens', () => {
    const { toldSeconds, gapSeconds } = getTimingPicture({
      ...moment,
      clicks: [heard(0.2), heard(0.5), heard(0.21)],
    });
    expect([toldSeconds, gapSeconds]).toEqual([0.21, 0.21]);
  });

  it('keeps the lower half flat and says no number when nothing is heard', () => {
    const picture = getTimingPicture({
      ...moment,
      clicks: moment.clicks.concat({ playedAt: 0 }, { playedAt: 0 }),
    });
    expect(getGrown(picture.bars)).toEqual(new Set([0]));
    expect([picture.number, picture.ruler]).toEqual([0, 0]);
  });

  it('turns green only when it is sure and the halves have met', () => {
    const laid = { ...moment, scene: 'laid', numberLeft: true } as const;
    const met = { met: true, seconds: 1 };
    expect(getTimingPicture({ ...laid, meeting: met })).toMatchObject({
      fitting: 1,
      gapSeconds: 0,
      number: 0,
    });
    const unsure = { ...laid, sure: false, meeting: met };
    expect(getTimingPicture(unsure).fitting).toBe(0);
    const parted = { met: false, seconds: 1 };
    const apart = { ...laid, gapSeconds: -0.03, meeting: parted };
    expect(getTimingPicture(apart)).toMatchObject({
      fitting: 0,
      gapSeconds: -0.03,
    });
  });

  it('comes from the picture before without a jump', () => {
    const met = { met: true, seconds: 1 };
    const from = getTimingPicture({
      ...moment,
      scene: 'laid',
      meeting: met,
    });
    const to = getTimingPicture({ ...moment, scene: 'ask' });
    const start = mixTimingPictures(from, to, 0);
    expect(start.gapSeconds).toBe(from.gapSeconds);
    expect(start.fitting).toBe(1);
    expect(mixTimingPictures(from, to, 1)).toBe(to);
  });
});
