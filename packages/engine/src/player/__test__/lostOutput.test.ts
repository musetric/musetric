import { type AudioDevice } from '@musetric/audio/recording';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCursorStage, type CursorStage } from './cursor.fixtures.js';

const standMs = 200;
const toldMs = standMs + 10;
const listSettleMs = 300;
const readLimitMs = 1000;
const answerMs = 60;

const output = (deviceId: string, groupId = deviceId): AudioDevice => ({
  deviceId,
  groupId,
  kind: 'audiooutput',
  label: deviceId,
});

const headphones = [
  output('default', 'headphones'),
  output('headphones'),
  output('speakers'),
];
const speakersFirst = [
  output('default', 'speakers'),
  output('headphones'),
  output('speakers'),
];
const headphonesGone = [output('default', 'speakers'), output('speakers')];
const hidden: AudioDevice[] = [];

type ReadDevices = () => Promise<AudioDevice[]>;

const listing =
  (devices: AudioDevice[]): ReadDevices =>
  async () =>
    Promise.resolve(devices);

const never: ReadDevices = async () => new Promise(() => undefined);
const rejecting: ReadDevices = async () =>
  Promise.reject(new Error('The devices cannot be read'));

describe('the answer of the page to a lost output', () => {
  let opened: CursorStage | undefined = undefined;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    opened?.close();
    opened = undefined;
  });

  const openPlaying = async (outputs: AudioDevice[]) => {
    const reads: ReadDevices[] = [];
    let read = listing(outputs);
    const stage = await createCursorStage({
      engine: 'browser',
      latencyFrames: 1024,
      burstFrames: 128,
      tempo: 1,
      outputBreakMs: 100,
      readDevices: async () => (reads.shift() ?? read)(),
    });
    opened = stage;
    await stage.settle(stage.player.play());
    await stage.run(500);
    const hears = async (ms: number) => {
      const heardFrames = stage.soundFrames();
      await stage.run(ms);
      return stage.soundFrames() > heardFrames;
    };
    return {
      stage,
      hears,
      list: (...next: [...ReadDevices[], ReadDevices]) => {
        read = next[next.length - 1];
        reads.splice(0, reads.length, ...next.slice(0, -1));
      },
    };
  };

  it.each([
    ['hidden', hidden, hidden, 50],
    ['named and gone', headphones, headphonesGone, listSettleMs + 50],
  ])(
    'stops the song and lets the next Play sound, the outputs %s',
    async (_name, before, after, answeredMs) => {
      const { stage, hears, list } = await openPlaying(before);
      stage.standOutput(standMs);
      list(listing(after));
      expect(await hears(toldMs + answeredMs)).toBe(false);
      expect(stage.playing()).toBe(false);
      await stage.settle(stage.player.play());
      expect(await hears(300)).toBe(true);
    },
  );

  it.each([
    ['rejects', rejecting, listSettleMs + 50],
    ['never answers', never, listSettleMs + readLimitMs + 50],
  ])(
    'stops the song in time when the read of the outputs %s, and the next Play sounds',
    async (_name, read, answeredMs) => {
      const { stage, hears, list } = await openPlaying(headphones);
      stage.standOutput(standMs);
      list(read);
      expect(await hears(toldMs + answeredMs)).toBe(false);
      expect(stage.playing()).toBe(false);
      await stage.settle(stage.player.play());
      expect(await hears(1000)).toBe(true);
      expect(stage.playing()).toBe(true);
    },
  );

  it('changes nothing by a late answer, also with a second loss in between', async () => {
    const { stage, hears, list } = await openPlaying(headphones);
    const first = Promise.withResolvers<AudioDevice[]>();
    const second = Promise.withResolvers<AudioDevice[]>();
    stage.standOutput(standMs);
    list(async () => first.promise, listing(headphonesGone));
    await stage.run(toldMs + listSettleMs + readLimitMs + 50);
    await stage.settle(stage.player.play());
    expect(await hears(300)).toBe(true);
    stage.standOutput(standMs);
    list(async () => second.promise);
    await stage.run(toldMs + listSettleMs + 50);
    first.resolve(headphones);
    expect(await hears(100)).toBe(false);
    second.resolve(headphonesGone);
    expect(await hears(100)).toBe(true);
    stage.changeDevices();
    await stage.run(50);
    expect(stage.playing()).toBe(true);
  });

  it('leaves the song playing when the late answer comes to the next Play', async () => {
    const { stage, hears, list } = await openPlaying(headphones);
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.standOutput(standMs);
    list(async () => late.promise, never);
    await stage.run(toldMs + listSettleMs + readLimitMs + 50);
    await stage.settle(stage.player.play());
    await stage.run(300);
    late.resolve(headphonesGone);
    await stage.run(50);
    expect(stage.playing()).toBe(true);
    expect(await hears(100)).toBe(true);
  });

  it.each([
    ['named and gone', headphonesGone],
    ['named and still there', headphones],
  ])(
    'plays after the answer what was pressed while it was awaited, the outputs %s',
    async (_name, after) => {
      const { stage, hears, list } = await openPlaying(headphones);
      stage.standOutput(standMs);
      await stage.run(toldMs);
      list(listing(after));
      await stage.settle(stage.player.stop());
      const playing = stage.player.play();
      stage.changeDevices();
      expect(await hears(listSettleMs - 50)).toBe(false);
      await stage.settle(playing);
      expect(await hears(300)).toBe(true);
      expect(stage.playing()).toBe(true);
    },
  );

  it.each([
    ['hidden', hidden, hidden, 2 * answerMs],
    ['named and gone', headphones, headphonesGone, listSettleMs + 50],
  ])(
    'plays from the stop what the media card asked while the song still seemed to play, the outputs %s',
    async (_name, before, after, answeredMs) => {
      const { stage, hears, list } = await openPlaying(before);
      stage.delayAnswers(answerMs);
      stage.standOutput(standMs);
      list(listing(after));
      await stage.run(toldMs + answerMs);
      const playing = stage.player.play();
      stage.changeDevices();
      expect(await hears(answerMs - 10)).toBe(false);
      await stage.settle(playing);
      expect(await hears(answeredMs + 300)).toBe(true);
      expect(stage.playing()).toBe(true);
    },
  );

  it.each([
    ['hidden', hidden, hidden, false],
    ['named and gone', headphones, headphonesGone, false],
    ['named and still there', headphones, headphones, true],
  ])(
    'plays only on its own output what was pressed before the loss was told, the outputs %s',
    async (_name, before, after, sounds) => {
      const { stage, hears, list } = await openPlaying(before);
      const answeredAt = stage.now() + toldMs + listSettleMs;
      stage.standOutput(standMs);
      list(listing(after));
      await stage.run(100);
      const stopping = stage.player.stop();
      const playing = stage.player.play();
      await stage.settle(stopping);
      await stage.settle(playing);
      expect(await hears(answeredAt - 50 - stage.now())).toBe(false);
      expect(await hears(1500)).toBe(sounds);
      expect(stage.playing()).toBe(sounds);
    },
  );

  it.each([
    ['before', 0, 50],
    ['inside', 50, 0],
  ])(
    'stops the song when the default moves %s the stand and the output goes next',
    async (_name, standsMs, movedMs) => {
      const { stage, hears, list } = await openPlaying(headphones);
      if (standsMs > 0) {
        stage.standOutput(standMs);
        await stage.run(standsMs);
      }
      list(listing(speakersFirst));
      stage.changeDevices();
      if (movedMs > 0) {
        await stage.run(movedMs);
        stage.standOutput(standMs);
      }
      await stage.run(50);
      list(listing(headphonesGone));
      stage.changeDevices();
      expect(await hears(toldMs + listSettleMs + 50)).toBe(false);
      expect(stage.playing()).toBe(false);
      await stage.settle(stage.player.play());
      expect(await hears(300)).toBe(true);
    },
  );

  it('stops the song at a loss that begins before the list that came too late', async () => {
    const { stage, hears, list } = await openPlaying(headphones);
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.standOutput(standMs);
    list(never, async () => late.promise, listing(headphonesGone));
    await stage.run(toldMs + listSettleMs + readLimitMs + 50);
    await stage.settle(stage.player.play());
    expect(await hears(300)).toBe(true);
    stage.standOutput(standMs);
    await stage.run(50);
    late.resolve(headphonesGone);
    expect(await hears(toldMs + listSettleMs + 50)).toBe(false);
    expect(stage.playing()).toBe(false);
  });

  it('goes on with the song at a stand right after the list that came too late', async () => {
    const { stage, hears, list } = await openPlaying(headphones);
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.standOutput(standMs);
    list(never, async () => late.promise, listing(headphones));
    await stage.run(toldMs + listSettleMs + readLimitMs + 50);
    await stage.settle(stage.player.play());
    await stage.run(300);
    late.resolve(headphones);
    await stage.run(50);
    stage.standOutput(standMs);
    await stage.run(toldMs + listSettleMs + 50);
    expect(stage.playing()).toBe(true);
    expect(await hears(100)).toBe(true);
  });

  it('adds no Stop to a Stop pressed inside the stand', async () => {
    const { stage, hears } = await openPlaying(hidden);
    stage.standOutput(standMs);
    await stage.run(100);
    await stage.settle(stage.player.stop());
    const place = stage.cursor.at(-1)?.frameIndex;
    expect(await hears(500)).toBe(false);
    expect(stage.cursor.at(-1)?.frameIndex).toBe(place);
    await stage.settle(stage.player.play());
    expect(await hears(300)).toBe(true);
  });

  it('goes on with the song when its output is still there', async () => {
    const { stage, hears } = await openPlaying(headphones);
    const stoodAt = stage.now();
    stage.standOutput(standMs);
    await stage.run(1000);
    const startedMs = stage.heardStartsMs.at(-1) ?? 0;
    expect(startedMs - stoodAt).toBeLessThan(toldMs + listSettleMs + 50);
    expect(stage.card.filter((told) => told.atMs > stoodAt)).toHaveLength(2);
    expect(await hears(100)).toBe(true);
    expect(stage.playing()).toBe(true);
  });
});
