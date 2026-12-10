import { describe, expect, it } from 'vitest';
import { measureVoiceLevel } from '../voiceLevel.js';
import { microphone, openStand, storageKey, sung } from './stand.js';

describe('the level of the voice', () => {
  it('sets the voice 9 dB over a song of -14 LUFS', () => {
    expect(measureVoiceLevel(sung(-33))).toEqual({
      kind: 'measured',
      level: expect.closeTo(25.12, 2),
      wantedLevel: expect.closeTo(25.12, 2),
    });
  });

  it('says a level over 32 rather than cutting it in silence', () => {
    expect(measureVoiceLevel(sung(-50))).toEqual({
      kind: 'measured',
      level: 32,
      wantedLevel: expect.closeTo(177.83, 2),
    });
  });

  it('keeps nothing after less than 3 s of singing', async () => {
    const stand = openStand();
    stand.sing(sung(-33, 2.9));
    await stand.monitoring.startLevelMeasure();
    const measure = await stand.monitoring.finishLevelMeasure();
    expect(measure).toEqual({ kind: 'short', sungSeconds: 2.9 });
    expect(stand.calls).toEqual(['listen', 'measure']);
    expect(stand.storage.has(storageKey)).toBe(false);
    expect(stand.store.get().monitorCalibrated).toBe(false);
  });

  it('restores the level of each microphone when the input changes', () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.audioDevices = [microphone('left'), microphone('right')];
      state.microphoneDeviceId = 'left';
    });
    stand.monitoring.keepLevel(5);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'right';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 8,
      monitorBalance: 8,
      monitorCalibrated: false,
    });
    stand.monitoring.setLevel(3);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'left';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 5,
      monitorBalance: 5,
      monitorCalibrated: true,
    });
    expect(JSON.parse(stand.storage.get(storageKey) ?? '{}')).toEqual({
      'audioinput:left': { balance: 5, level: 5, calibrated: true },
      'audioinput:right': { balance: 8, level: 3, calibrated: false },
    });
  });

  it('gives a broken stored level the default of 8', () => {
    const stand = openStand(
      JSON.stringify({
        'audioinput:left': { balance: 'loud', level: 2, calibrated: true },
        'audioinput:right': { balance: 4, level: 2, calibrated: true },
      }),
    );
    stand.store.update((state) => {
      state.audioDevices = [microphone('left'), microphone('right')];
      state.microphoneDeviceId = 'left';
    });
    expect(stand.store.get().monitorLevel).toBe(8);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'right';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 2,
      monitorBalance: 4,
    });
  });

  it('keeps a level from silence to twice the most balance with its calibration', () => {
    const stand = openStand(
      JSON.stringify({
        'audioinput:left': { balance: 32, level: 64, calibrated: true },
        'audioinput:right': { balance: 4, level: 0, calibrated: true },
      }),
    );
    stand.store.update((state) => {
      state.audioDevices = [microphone('left'), microphone('right')];
      state.microphoneDeviceId = 'left';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 64,
      monitorBalance: 32,
      monitorCalibrated: true,
    });
    stand.store.update((state) => {
      state.microphoneDeviceId = 'right';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 0,
      monitorBalance: 4,
      monitorCalibrated: true,
    });
  });
});
