import { afterEach, describe, expect, it, vi } from 'vitest';
import { voiceLevelStorageKey } from '../store.js';
import { device, openStand, sung } from './voiceLevel.fixtures.js';

const near = (value: number): unknown => expect.closeTo(value, 6);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the level of the voice', () => {
  it('raises a voice heard at -40 LUFS to -16.5 LUFS in a song with no singer', async () => {
    const stand = openStand();
    expect(await stand.singTake(sung(-40))).toEqual({
      kind: 'measured',
      voiceDb: -40,
      offDb: 0,
      overFloorDb: 30,
    });
    expect(stand.calls).toEqual([
      'open left',
      'listen',
      'sing',
      'finish',
      'close',
    ]);
    await stand.keepVoice(-40);
    expect(stand.store.get().voiceLevel.gainDb).toBe(23.5);
  });

  it('brings the same voice to the singer of each song', async () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    await stand.keepVoice(-40);
    expect(stand.store.get().voiceLevel.gainDb).toBe(26);
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel.gainDb).toBe(20);
    stand.voiceLevel.setLead(undefined);
    expect(stand.store.get().voiceLevel.gainDb).toBe(23.5);
  });

  it('holds a loud microphone under the limiter while it is measured', async () => {
    const stand = openStand();
    await stand.keepVoice(-40);
    const release = stand.voiceLevel.holdUnlimited();
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 10,
      asideDb: 0,
    });
    release();
    expect(stand.store.get().voiceLevel.gainDb).toBe(23.5);
    await stand.keepVoice(-20);
    stand.voiceLevel.holdUnlimited();
    expect(stand.store.get().voiceLevel.gainDb).toBe(3.5);
  });

  it('gives the same gain after a quiet place as after a loud one', async () => {
    const stand = openStand();
    const quiet = Array.from({ length: 200 }, () => -32);
    const loud = Array.from({ length: 200 }, () => -20);
    const lead = { blockSeconds: 0.1, lufs: [...quiet, ...loud] };
    stand.voiceLevel.setLead(-15);
    stand.seek(4);
    const inQuiet = await stand.singTake(sung(-52), lead);
    stand.seek(24);
    const inLoud = await stand.singTake(sung(-40), lead);
    expect(inQuiet).toEqual(inLoud);
  });

  it('brings a take heard off the singer onto the singer, in this song and the next', async () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    await stand.keepVoice(-40);
    stand.voiceLevel.keepHeard({ heardDb: -4.5, asideDb: 0 });
    expect(stand.store.get().voiceLevel.gainDb).toBe(30.5);
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel.gainDb).toBe(24.5);
    stand.voiceLevel.keepHeard({ heardDb: 0, asideDb: 0 });
    expect(stand.store.get().voiceLevel.gainDb).toBe(24.5);
  });

  it('sets a microphone that had no level from the take it was heard in', () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 0,
      set: false,
    });
    stand.voiceLevel.keepHeard({ heardDb: -12, asideDb: 0 });
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 12,
      set: true,
    });
  });

  it.each([
    ['the level it had', { 'audioinput:left': { voiceDb: -40.1 } }],
    ['no level', {}],
  ])('gives a microphone back %s', (_, kept) => {
    const stored = JSON.stringify(kept);
    const stand = openStand({ stored: { [voiceLevelStorageKey]: stored } });
    stand.voiceLevel.setLead(-14.3);
    const { voiceLevel } = stand.store.get();
    const putBack = stand.voiceLevel.keepHeard({ heardDb: -2.3, asideDb: 0 });
    expect(stand.store.get().voiceLevel.gainDb).toBeCloseTo(
      voiceLevel.gainDb + 2.3,
    );
    putBack();
    expect(stand.store.get().voiceLevel).toEqual(voiceLevel);
    expect(stand.storage.get(voiceLevelStorageKey)).toBe(stored);
  });

  it('gives back nothing over a level found since', async () => {
    const stand = openStand();
    const putBack = stand.voiceLevel.keepHeard({ heardDb: -2.3, asideDb: 0 });
    await stand.keepVoice(-40);
    putBack();
    expect(stand.store.get().voiceLevel.gainDb).toBe(23.5);
  });

  it('stands as far from the singer of each song as it was set by hand', async () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    await stand.keepVoice(-40);
    stand.voiceLevel.setAside(3);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 29,
      asideDb: 3,
    });
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel.gainDb).toBe(23);
    stand.voiceLevel.setAside(-24);
    expect(stand.store.get().voiceLevel.gainDb).toBe(-4);
    await stand.keepVoice(-40);
    expect(stand.store.get().voiceLevel.asideDb).toBe(0);
  });

  it('is set by hand before anyone sang', () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    stand.voiceLevel.setAside(6);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 6,
      asideDb: 6,
      set: true,
      sung: false,
    });
  });

  describe.each([
    ['no level', {}, { gainDb: 0, asideDb: 0, set: false, sung: false }],
    [
      'a level',
      { 'audioinput:left': { voiceDb: -40, asideDb: 3 } },
      { gainDb: 29, asideDb: 3, set: true, sung: true },
    ],
  ])('a check by ear of a microphone with %s', (_, entries, before) => {
    const openCheck = () => {
      const stored = JSON.stringify(entries);
      const stand = openStand({ stored: { [voiceLevelStorageKey]: stored } });
      stand.voiceLevel.setLead(-14);
      expect(stand.store.get().voiceLevel).toMatchObject(before);
      const trial = stand.voiceLevel.tryHeard(-14.7);
      const readKept = (): unknown =>
        JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '');
      expect(stand.store.get().voiceLevel).toMatchObject({
        gainDb: near(before.gainDb),
        asideDb: -14.7,
        set: before.set,
        sung: true,
      });
      expect(readKept()).toEqual(entries);
      return { ...stand, trial, readKept };
    };

    it('leaves it as it was when nothing is chosen', () => {
      const { store, trial, readKept } = openCheck();
      trial.end();
      expect(store.get().voiceLevel).toMatchObject(before);
      expect(readKept()).toEqual(entries);
    });

    it('keeps the distance that was heard once it is chosen', () => {
      const { store, trial, readKept } = openCheck();
      trial.keep();
      trial.end();
      expect(store.get().voiceLevel).toMatchObject({
        gainDb: near(before.gainDb),
        asideDb: -14.7,
        set: true,
      });
      expect(readKept()).toEqual({
        'audioinput:left': {
          voiceDb: near(-28.7 - before.gainDb),
          asideDb: -14.7,
        },
      });
    });

    it('keeps the distance the slider was moved to', () => {
      const { store, voiceLevel, trial } = openCheck();
      voiceLevel.setAside(1);
      trial.keep();
      trial.end();
      const { gainDb, asideDb, set } = store.get().voiceLevel;
      expect(gainDb).toBeCloseTo(before.gainDb + 15.7);
      expect({ asideDb, set }).toEqual({ asideDb: 1, set: true });
    });
  });

  it('is missing for each microphone nobody set, and for no other', async () => {
    const stand = openStand();
    const isMissing = () => stand.store.get().voiceLevel.missing;
    expect(isMissing()).toBe(true);
    await stand.keepVoice(-40);
    expect(isMissing()).toBe(false);
    stand.choose('right');
    expect(isMissing()).toBe(true);
    const askAgain = stand.voiceLevel.skip();
    expect(isMissing()).toBe(false);
    askAgain();
    expect(isMissing()).toBe(true);
    stand.voiceLevel.setAside(0);
    expect(isMissing()).toBe(false);
  });

  it('is not missing before the microphones are named, once one was set', () => {
    const kept = {
      [voiceLevelStorageKey]: JSON.stringify({
        'audioinput:left': { voiceDb: -40 },
      }),
    };
    const isMissing = (options: Parameters<typeof openStand>[0]) =>
      openStand(options).store.get().voiceLevel.missing;
    expect(isMissing({ hidden: true, stored: kept })).toBe(false);
    expect(isMissing({ hidden: true })).toBe(true);
  });

  it('says how far a voice past +45 dB stays off rather than raising the room with it', async () => {
    const stand = openStand();
    expect(await stand.singTake(sung(-70))).toMatchObject({
      kind: 'measured',
      offDb: -8.5,
    });
    await stand.keepVoice(-70);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 45,
      asideDb: -8.5,
    });
  });

  it('keeps nothing after less than 3 s of singing', async () => {
    const stand = openStand();
    const measure = await stand.singTake(sung(-40, 2.9));
    expect(measure).toEqual({
      kind: 'short',
      sungSeconds: 2.9,
      singingSeconds: 8,
    });
    expect(stand.storage.has(voiceLevelStorageKey)).toBe(false);
    expect(stand.store.get().voiceLevel.set).toBe(false);
  });

  it('preserves the previous microphone level when only 0.2 s pass the gate', async () => {
    const stand = openStand();
    await stand.keepVoice(-36);
    expect(await stand.singTake(sung(-40, 0.2))).toEqual({
      kind: 'short',
      sungSeconds: 0.2,
      singingSeconds: 8,
    });
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 19.5,
      set: true,
    });
    expect(JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '')).toEqual({
      'audioinput:left': { voiceDb: -36 },
    });
  });

  it('restores the level of each microphone when the input changes', async () => {
    const stand = openStand();
    await stand.keepVoice(-28.5);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 12,
      set: true,
    });
    stand.choose('right');
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 0,
      set: false,
    });
    stand.choose('left');
    expect(stand.store.get().voiceLevel.gainDb).toBe(12);
    expect(JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '')).toEqual({
      'audioinput:left': { voiceDb: -28.5 },
    });
  });

  it('raises the unset microphone of a phone by 18 dB', async () => {
    const stand = openStand({ builtInIds: ['phone'] });
    stand.choose('phone');
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel).toMatchObject({
        gainDb: 18,
        set: false,
      });
    });
  });

  it('refuses the step while the speaker of a phone sings into its microphone', async () => {
    const stand = openStand({ builtInIds: ['phone'] });
    stand.choose('phone');
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'speaker';
    });
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
    });
    expect(stand.store.get().voiceLevel).toMatchObject({
      refused: true,
      missing: false,
    });
    await expect(stand.voiceLevel.listen(undefined)).rejects.toThrow();
    expect(stand.calls).toEqual([]);
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'headphones';
    });
    expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(false);
    expect(stand.store.get().voiceLevel.refused).toBe(false);
  });

  it('takes the step on the speaker of a phone where the engine takes the song out of the microphone', async () => {
    const stand = openStand({ builtInIds: ['phone'], takesOutSong: true });
    stand.choose('phone');
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'speaker';
    });
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
    });
    expect(stand.store.get().voiceLevel.refused).toBe(false);
    expect(await stand.singTake(sung(-40))).toMatchObject({
      kind: 'measured',
      voiceDb: -40,
    });
    expect(stand.calls).toEqual([
      'open phone',
      'listen',
      'sing',
      'finish',
      'close',
    ]);
  });

  it('hears the song only through the output that the system calls built in', () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.audioDevices = [
        { ...device('audioinput', 'laptop'), sourceKind: 'builtIn' },
        {
          ...device('audiooutput', 'interface', 'Speakers (USB Audio)'),
          sourceKind: 'unknown',
        },
        {
          ...device('audiooutput', 'built in', 'Speakers'),
          sourceKind: 'builtIn',
        },
      ];
      state.microphoneDeviceId = 'laptop';
      state.audioOutputDeviceId = 'interface';
    });
    expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(false);
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'built in';
    });
    expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
  });

  it('drops a broken stored level', () => {
    const stand = openStand({
      stored: {
        [voiceLevelStorageKey]: JSON.stringify({
          'audioinput:left': { voiceDb: 'loud' },
        }),
      },
    });
    expect(stand.store.get().voiceLevel.set).toBe(false);
  });
});
