import { describe, expect, it } from 'vitest';
import { clickWave } from '../clickWave.js';
import {
  getTimingPicture,
  meetingRestsAtSeconds,
  mixTimingPictures,
  type TimingMoment,
  type TimingPicture,
} from '../timingStory.js';

const long = 60_000;

const moment: TimingMoment = {
  scene: 'run',
  sceneSeconds: 0,
  now: long,
  delaySeconds: 0.2,
  gapSeconds: 0.2,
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
      scene: 'failed',
      clicks: moment.clicks.concat({ playedAt: 0 }, { playedAt: 0 }),
    });
    expect(getGrown(picture.bars)).toEqual(new Set([0]));
    expect([picture.number, picture.ruler]).toEqual([0, 0]);
  });

  it('closes the halves to the pixel and keeps the number', () => {
    const clicks = Array.from({ length: 5 }, () => heard(0.21));
    const met = { ...moment, scene: 'met', clicks } as const;
    const before = getTimingPicture(met);
    expect(before.gapSeconds).toBeCloseTo(0.2);
    expect(before.fitting).toBe(0);
    const { gapSeconds, fitting, toldSeconds, bars } = getTimingPicture({
      ...met,
      sceneSeconds: meetingRestsAtSeconds,
    });
    expect([gapSeconds, fitting, toldSeconds]).toEqual([0, 1, 0.2]);
    expect(bars).toEqual(
      bars.map(() => ({ light: 1, grown: 1, lateSeconds: 0 })),
    );
  });

  it('rests on the closed wave when nothing was measured in this window', () => {
    expect(getTimingPicture({ ...moment, scene: 'met' }).gapSeconds).toBe(0);
  });

  it('follows the slider with the whole wave', () => {
    const { bars, gapSeconds, toldSeconds } = getTimingPicture({
      ...moment,
      scene: 'hand',
      gapSeconds: 0.19,
    });
    expect(getGrown(bars)).toEqual(new Set([1]));
    expect([gapSeconds, toldSeconds]).toEqual([0.19, 0.2]);
  });

  it('comes from the picture before without a jump', () => {
    const from = getTimingPicture({ ...moment, scene: 'met' });
    const to = getTimingPicture({ ...moment, scene: 'hand' });
    const start = mixTimingPictures(from, to, 0);
    expect(start.gapSeconds).toBe(from.gapSeconds);
    expect(start.fitting).toBe(1);
    expect(mixTimingPictures(from, to, 1)).toBe(to);
  });
});
