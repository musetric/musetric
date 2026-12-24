import { afterEach, describe, expect, it } from 'vitest';
import { createCursorStage, type CursorStage } from './cursor.fixtures.js';
import { rate } from './player.fixtures.js';
import { type StageEngineKind } from './stageEngine.fixtures.js';

const stemLevel = 0.1;
const range = { fromFrame: 2 * rate, toFrame: 2.5 * rate };
const mixer = { lead: 0, backing: 0.5, instrumental: 1.5 };
const mixerLevel = stemLevel * (mixer.backing + mixer.instrumental);
const fadeFrames = 256;

type Pass = { frames: number; level: number };

const readPasses = (sound: readonly Float32Array[]): Pass[] => {
  const passes: Pass[] = [];
  let sounding = false;
  for (const sample of sound.flatMap((block) => [...block])) {
    const last = passes.at(-1);
    if (sample === 0) {
      sounding = false;
    } else if (sounding && last) {
      last.frames += 1;
      last.level = Math.max(last.level, sample);
    } else {
      passes.push({ frames: 1, level: sample });
      sounding = true;
    }
  }
  return passes;
};

const readSteepest = (sound: readonly Float32Array[]): number => {
  const samples = sound.flatMap((block) => [...block]);
  return samples.reduce(
    (steepest, sample, index) =>
      Math.max(steepest, Math.abs(sample - (samples[index - 1] ?? 0))),
    0,
  );
};

const engines: StageEngineKind[] = ['browser', 'native'];

describe.each(engines)('one track alone in the %s engine', (engine) => {
  let opened: CursorStage | undefined = undefined;

  afterEach(() => {
    opened?.close();
    opened = undefined;
  });

  const openStage = async (): Promise<CursorStage> => {
    const stage = await createCursorStage({
      engine,
      burstFrames: 128,
      latencyFrames: 1024,
      tempo: 1,
    });
    opened = stage;
    stage.player.setTrackVolume('lead', mixer.lead);
    stage.player.setTrackVolume('backing', mixer.backing);
    stage.player.setTrackVolume('instrumental', mixer.instrumental);
    return stage;
  };

  const readLevel = async (stage: CursorStage): Promise<number | undefined> => {
    await stage.run(100);
    return stage.sound.at(-1)?.at(-1);
  };

  it('plays the stretch once for every track, and no edge of it clicks', async () => {
    const stage = await openStage();

    await stage.settle(
      stage.player.playSolo(range, [['lead'], ['instrumental']]),
    );
    await stage.run(200);

    const passes = readPasses(stage.sound);
    expect(passes).toHaveLength(2);
    const [lead, instrumental] = passes;
    const frameCount = range.toFrame - range.fromFrame;
    expect(Math.abs(lead.frames - frameCount)).toBeLessThanOrEqual(2);
    expect(Math.abs(instrumental.frames - frameCount)).toBeLessThanOrEqual(2);
    expect(lead.level).toBeCloseTo(stemLevel);
    expect(instrumental.level).toBeCloseTo(stemLevel * mixer.instrumental);
    expect(readSteepest(stage.sound)).toBeLessThan(
      (2 * instrumental.level) / fadeFrames,
    );
    expect(stage.playing()).toBe(false);
  });

  it('plays two tracks together and nothing beside them', async () => {
    const stage = await openStage();

    const whole = stage.player.playSolo(range, [['lead', 'instrumental']]);
    expect(await readLevel(stage)).toBeCloseTo(
      stemLevel * (1 + mixer.instrumental),
    );

    await stage.settle(whole);
    expect(stage.playing()).toBe(false);
  });

  it('gives the mixer its volumes back after a Stop', async () => {
    const stage = await openStage();
    const listening = stage.player.playSolo(range, [
      ['lead'],
      ['instrumental'],
    ]);
    expect(await readLevel(stage)).toBeCloseTo(stemLevel);

    await stage.settle(stage.player.stop());
    await listening;
    await stage.settle(stage.player.play());

    expect(await readLevel(stage)).toBeCloseTo(mixerLevel);
  });

  it('gives the mixer its volumes back when the song goes on elsewhere', async () => {
    const stage = await openStage();
    const listening = stage.player.playSolo(range, [
      ['lead'],
      ['instrumental'],
    ]);
    await stage.run(100);

    stage.player.seek(5 * rate, 'player');
    await listening;

    expect(await readLevel(stage)).toBeCloseTo(mixerLevel);
    expect(stage.playing()).toBe(true);
  });

  it('plays the last stretch that was asked for', async () => {
    const stage = await openStage();
    const first = stage.player.playSolo(range, [['lead'], ['lead']]);
    await stage.run(100);

    const next = { fromFrame: 4 * rate, toFrame: 4.25 * rate };
    await stage.settle(stage.player.playSolo(next, [['instrumental']]));
    await first;

    expect(stage.playing()).toBe(false);
    await stage.settle(stage.player.play());
    expect(await readLevel(stage)).toBeCloseTo(mixerLevel);
  });
});
