import { describe, expect, it } from 'vitest';
import { goalOverSingerDb } from '../../voiceLevel/level.js';
import { measureSinging } from '../sungLoudness.js';
import { judgeTakeLoudness } from '../verdict.js';
import { roomDb, singAlong, singLead } from './verdict.fixtures.js';

const gainsDb = [-15, 0, 15, 30];

describe('the loudness of whatever was sung', () => {
  const lead = singLead(16);
  const evenLead = Array.from(
    { length: 50 },
    (_, block) => -20 + 5 * Math.sin(block),
  );

  it.each([
    ['a second of singing', 10, -60],
    ['a voice six decibels over a steady noise', 160, -26],
  ])('is found in %s', (_, blocks, noiseDb) => {
    const voice = lead.map((level, block) =>
      block < blocks ? Math.max(noiseDb, level) : noiseDb,
    );
    const { offsetDb } = measureSinging({ lead, voice });
    const besideSingerDb = (offsetDb ?? Infinity) + goalOverSingerDb;
    expect(Math.abs(besideSingerDb)).toBeLessThan(1.5);
  });

  it('is found in an even voice without a pause', () => {
    const voice = evenLead.map((level) => -30 + (level + 20) * 0.6);
    const { offsetDb } = measureSinging({ lead: evenLead, voice });
    expect(offsetDb).toBeCloseTo(-12.6, 0);
    const { offset } = judgeTakeLoudness({ lead: evenLead, voice });
    expect(offset?.offsetDb).toBeCloseTo(offsetDb ?? 0);
  });

  it('does not depend on how high the microphone stood', () => {
    const sung = singAlong(lead, () => -20);
    const numberAt = (gainDb: number) => {
      const voice = sung.map((level) => level + gainDb);
      return (measureSinging({ lead, voice }).offsetDb ?? 0) - gainDb;
    };
    const numbers = gainsDb.map(numberAt);
    expect(Math.max(...numbers) - Math.min(...numbers)).toBeLessThan(0.1);
  });

  it.each([
    ['a quiet room', { level: roomDb, swell: 0 }],
    ['a steady noise', { level: -40, swell: 0.5 }],
    ['a swelling noise', { level: -40, swell: 8 }],
  ])('is not found where nobody sings: %s', (_, noise) => {
    const { level, swell } = noise;
    const voice = lead.map((__, block) => level + swell * Math.sin(block / 11));
    expect(measureSinging({ lead, voice }).offsetDb).toBeUndefined();
  });
});
