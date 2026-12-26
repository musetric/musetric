import { describe, expect, it } from 'vitest';
import { hearLeadUnder, isOverloaded, judgeTakeLoudness } from '../verdict.js';

const phraseBlocks = 30;
const pauseBlocks = 5;
const roomDb = -60;

const singLead = (seconds: number): number[] =>
  Array.from({ length: seconds * 10 }, (_, block) => {
    const at = block % (phraseBlocks + pauseBlocks);
    return at < phraseBlocks ? -20 + 4 * Math.sin(block / 3) : -80;
  });

const singAlong = (
  lead: readonly number[],
  offsetDb: (block: number) => number,
): number[] =>
  lead.map((level, block) => Math.max(roomDb, level + offsetDb(block)));

describe('the loudness of a take against the singer', () => {
  const lead = singLead(30);

  it('is fine when both sound alike', () => {
    const voice = singAlong(lead, () => 1);
    expect(judgeTakeLoudness({ lead, voice }).kind).toBe('fine');
  });

  it('is steady when the whole take stands aside', () => {
    const voice = singAlong(lead, () => -3);
    const { kind, offset, sungSeconds } = judgeTakeLoudness({ lead, voice });
    expect(kind).toBe('steady');
    expect(offset?.offsetDb).toBeCloseTo(-3, 1);
    expect(sungSeconds).toBeCloseTo(26, 0);
  });

  it('is uneven when the voice wanders', () => {
    const voice = singAlong(lead, (block) => (block < 150 ? -5 : 3));
    expect(judgeTakeLoudness({ lead, voice }).kind).toBe('uneven');
  });

  it('is far when it stands too far aside to correct', () => {
    const voice = singAlong(lead, () => -12);
    expect(judgeTakeLoudness({ lead, voice }).kind).toBe('far');
  });

  it('is short when little is sung together', () => {
    const start = lead.slice(0, 90);
    const voice = singAlong(start, () => -3);
    expect(judgeTakeLoudness({ lead: start, voice }).kind).toBe('short');
  });

  it('hears no voice in a room where nobody sings', () => {
    const silent = lead.map(() => roomDb);
    expect(judgeTakeLoudness({ lead, voice: silent })).toEqual({
      kind: 'none',
      leadSeconds: 26,
      sungSeconds: 0,
      heldSeconds: 0,
    });
    const noisy = lead.map((_, block) => roomDb + (block % 5 < 2 ? 8 : 0));
    expect(judgeTakeLoudness({ lead, voice: noisy }).kind).toBe('none');
    const knocked = lead.map((_, block) => roomDb + (block % 10 < 3 ? 15 : 0));
    expect(judgeTakeLoudness({ lead, voice: knocked }).kind).toBe('none');
  });

  it('hears a very quiet voice', () => {
    const voice = singAlong(lead, () => -20);
    expect(judgeTakeLoudness({ lead, voice }).kind).toBe('far');
  });

  it('hears a voice whose pauses the microphone cuts to silence', () => {
    const voice = lead.map((level) => (level > roomDb ? -23 : -120));
    const { kind, offset, sungSeconds } = judgeTakeLoudness({ lead, voice });
    expect(kind).toBe('steady');
    expect(offset?.offsetDb).toBeCloseTo(-3.7, 0);
    expect(sungSeconds).toBeCloseTo(26, 0);
    const knocked = lead.map((_, block) => (block % 90 < 3 ? -30 : -120));
    expect(judgeTakeLoudness({ lead, voice: knocked }).kind).toBe('none');
  });

  it('hears a voice that comes with short stretches lost', () => {
    const voice = singAlong(lead, () => -12).map((level, block) =>
      block % 5 < 3 ? level : -120,
    );
    expect(judgeTakeLoudness({ lead, voice }).kind).toBe('far');
  });

  it('does not count a touch of the microphone', () => {
    const voice = singAlong(lead, () => 0);
    const touched = voice.with(100, 0).with(101, 5).with(200, 0);
    const { kind, offset } = judgeTakeLoudness({ lead, voice: touched });
    expect(kind).toBe('fine');
    expect(offset?.offsetDb).toBeCloseTo(0, 1);
  });
});

describe('the lead under a take', () => {
  const lead = {
    blockSeconds: 0.1,
    lufs: Array.from({ length: 100 }, (_, block) => -block),
  };

  it('is read where the take lies in the song, at its tempo', () => {
    const runs = [
      { songSeconds: 2, tempo: 1, lufs: [-20, -21, -22], topDb: [] },
      { songSeconds: 5.02, tempo: 0.5, lufs: [-30, -31, -32, -33], topDb: [] },
    ];
    expect(hearLeadUnder(runs, lead, 3)).toEqual({
      voice: [-20, -21, -22, -30, -31, -32, -33],
      lead: [-17, -18, -19, -47, -47, -48, -48],
    });
  });

  it('is silent past the end of the song', () => {
    const runs = [{ songSeconds: 9.9, tempo: 1, lufs: [-20, -20], topDb: [] }];
    expect(hearLeadUnder(runs, lead, 0).lead).toEqual([-99, -120]);
  });

  it('is silent before the start of the song', () => {
    const runs = [{ songSeconds: -0.1, tempo: 1, lufs: [-20, -20], topDb: [] }];
    expect(hearLeadUnder(runs, lead, 0).lead).toEqual([-120, 0]);
  });
});

describe('an overload of the microphone', () => {
  const gainDb = 6;
  const runAs = (broken: number[]) => ({
    songSeconds: 0,
    tempo: 1,
    lufs: [],
    topDb: Array.from({ length: 600 }, (_, block) =>
      broken.includes(block) ? gainDb : gainDb - 3,
    ),
  });

  it.each([
    ['one loud place', [10, 11], false],
    ['places far from each other', [10, 80, 150], false],
    ['three tenths of a second in ten seconds', [10, 60, 109], true],
    ['later in the take', [10, 500, 501, 502], true],
  ])('is told by how often it breaks up: %s', (_, broken, overloaded) => {
    expect(isOverloaded([runAs([]), runAs(broken)], gainDb)).toBe(overloaded);
  });

  it('is told from what the microphone gave, not from how loud the take is', () => {
    const run = runAs([10, 11, 12]);
    expect(isOverloaded([run], gainDb + 1)).toBe(false);
    expect(isOverloaded([run], gainDb - 6)).toBe(true);
  });
});
