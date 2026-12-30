import { afterEach, describe, expect, it, vi } from 'vitest';
import { voiceLevelStorageKey } from '../store.js';
import { device, openStand, sung } from './voiceLevel.fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the level of the voice', () => {
  it('raises a voice heard at -40 LUFS to 2 dB over a usual singer in a song without one', async () => {
    const stand = openStand();
    expect(await stand.singTake(sung(-40))).toEqual({
      kind: 'measured',
      voiceDb: -42,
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
    expect(stand.store.get().voiceLevel.gainDb).toBe(25.5);
  });

  it('brings the same voice 2 dB over the singer of each song', async () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    await stand.keepVoice(-40);
    expect(stand.store.get().voiceLevel.gainDb).toBe(28);
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel.gainDb).toBe(22);
    stand.voiceLevel.setLead(undefined);
    expect(stand.store.get().voiceLevel.gainDb).toBe(25.5);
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
    expect(stand.store.get().voiceLevel.gainDb).toBe(25.5);
    await stand.keepVoice(-20);
    stand.voiceLevel.holdUnlimited();
    expect(stand.store.get().voiceLevel.gainDb).toBe(5.5);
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
    expect(stand.store.get().voiceLevel.gainDb).toBe(32.5);
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel.gainDb).toBe(26.5);
    stand.voiceLevel.keepHeard({ heardDb: 0, asideDb: 0 });
    expect(stand.store.get().voiceLevel.gainDb).toBe(26.5);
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

  it('stands at the gain set by hand, and as far from the singer of the next song', async () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    await stand.keepVoice(-40);
    stand.voiceLevel.setGain(29);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 29,
      asideDb: 1,
      singerGainDb: 28,
    });
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 23,
      singerGainDb: 22,
    });
    stand.voiceLevel.setGain(60);
    expect(stand.store.get().voiceLevel.gainDb).toBe(45);
    stand.voiceLevel.setGain(-60);
    expect(stand.store.get().voiceLevel.gainDb).toBe(-20);
    await stand.keepVoice(-40);
    expect(stand.store.get().voiceLevel.asideDb).toBe(0);
  });

  it('is set by hand before anyone sang', () => {
    const stand = openStand();
    stand.voiceLevel.setLead(-14);
    stand.voiceLevel.setGain(6);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 6,
      asideDb: 0,
      singerGainDb: undefined,
      set: true,
    });
    stand.voiceLevel.setLead(-20);
    expect(stand.store.get().voiceLevel.gainDb).toBe(6);
  });

  it('stands as never set while it is calibrated anew, and as before if nothing was', async () => {
    const stand = openStand();
    await stand.keepVoice(-40);
    const read = () => stand.store.get().voiceLevel;
    const before = read();
    const unset = { gainDb: 0, singerGainDb: undefined, set: false };
    const letGo = stand.voiceLevel.holdUnset();
    expect(read()).toMatchObject(unset);
    letGo();
    expect(read()).toEqual(before);
    const release = stand.voiceLevel.holdUnset();
    stand.voiceLevel.keepHeard({ heardDb: -12, asideDb: 0 });
    release();
    expect(read()).toMatchObject({ gainDb: 12, set: true });
  });

  it('is missing for each microphone nobody set, and for no other', async () => {
    const stand = openStand();
    const isMissing = () => stand.store.get().voiceLevel.missing;
    expect(isMissing()).toBe(true);
    await stand.keepVoice(-40);
    expect(isMissing()).toBe(false);
    await stand.choose('right');
    expect(isMissing()).toBe(true);
    const askAgain = stand.voiceLevel.skip();
    expect(isMissing()).toBe(false);
    askAgain();
    expect(isMissing()).toBe(true);
    stand.voiceLevel.setGain(0);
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
    await stand.keepVoice(-70);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 45,
      singerGainDb: 55.5,
      asideDb: -10.5,
    });
  });

  it.each([
    ['sung', { voiceDb: -40 }, { gainDb: 26, asideDb: 0, singerGainDb: 26 }],
    [
      'moved by hand after it',
      { voiceDb: -40, asideDb: 2 },
      { gainDb: 28, asideDb: 0, singerGainDb: 28 },
    ],
    ['set by hand alone', { asideDb: 6 }, { gainDb: 6, asideDb: 0 }],
  ])(
    'keeps the gain of a number from before the goal, %s, until it is found anew',
    (_, voice, standing) => {
      const stored = {
        [voiceLevelStorageKey]: JSON.stringify({ 'audioinput:left': voice }),
      };
      const stand = openStand({ stored });
      stand.voiceLevel.setLead(-14);
      expect(stand.store.get().voiceLevel).toMatchObject(standing);
      stand.voiceLevel.setGain(standing.gainDb);
      const again = openStand({ stored: Object.fromEntries(stand.storage) });
      again.voiceLevel.setLead(-14);
      expect(again.store.get().voiceLevel).toMatchObject(standing);
    },
  );

  it('keeps nothing after less than 1 s of singing', async () => {
    const stand = openStand();
    const measure = await stand.singTake(sung(-40, 0.9));
    expect(measure).toEqual({
      kind: 'short',
      sungSeconds: 0.9,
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
      gainDb: 21.5,
      set: true,
    });
    expect(JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '')).toEqual({
      'audioinput:left': { voiceDb: -38, goalDb: 2 },
    });
  });

  it('restores the level of each microphone when the input changes', async () => {
    const stand = openStand();
    await stand.keepVoice(-28.5);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 14,
      set: true,
    });
    await stand.choose('right');
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 0,
      set: false,
    });
    await stand.choose('left');
    expect(stand.store.get().voiceLevel.gainDb).toBe(14);
    expect(JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '')).toEqual({
      'audioinput:left': { voiceDb: -30.5, goalDb: 2 },
    });
  });

  it('raises the unset microphone of a phone by 18 dB', async () => {
    const stand = openStand({ builtInIds: ['phone'] });
    await stand.choose('phone');
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel).toMatchObject({
        gainDb: 18,
        set: false,
      });
    });
  });

  it('refuses the step while the speaker of a phone sings into its microphone', async () => {
    const stand = openStand({ builtInIds: ['phone'] });
    await stand.choose('phone');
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
    await stand.choose('phone');
    await stand.route.chooseOutput('speaker');
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
    });
    expect(stand.store.get().voiceLevel.refused).toBe(false);
    expect(await stand.singTake(sung(-40))).toMatchObject({
      kind: 'measured',
      voiceDb: -42,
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
