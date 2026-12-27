import { describe, expect, it } from 'vitest';
import { createVoiceMeter } from '../voiceMeter.es.js';

const singing = Array.from({ length: 300 }, (_, block) =>
  block % 40 < 25 ? -40 + (block % 5) : -75,
);

const measure = (levels: readonly number[]) => {
  const meter = createVoiceMeter();
  meter.hear(levels);
  return meter.read() ?? NaN;
};

describe('the loudness of a voice', () => {
  it('is that of the singing, not of the pauses', () => {
    expect(measure(singing)).toBeGreaterThan(-39);
    expect(measure(singing)).toBeLessThan(-37);
  });

  it('is not raised by knocks far louder than the voice', () => {
    const knocked = singing.map((level, block) =>
      block % 30 < 3 ? level + 30 : level,
    );
    expect(Math.abs(measure(knocked) - measure(singing))).toBeLessThan(2);
  });

  it('is the same however its blocks come', () => {
    const meter = createVoiceMeter();
    for (const level of singing) {
      meter.hear([level]);
    }
    expect(meter.read()).toBe(measure(singing));
  });

  it('is unknown in silence and in a sound shorter than a second', () => {
    expect(createVoiceMeter().read()).toBeUndefined();
    expect(measure(new Array<number>(50).fill(-120))).toBeNaN();
    expect(measure([-20, -20, -20])).toBeNaN();
  });
});
