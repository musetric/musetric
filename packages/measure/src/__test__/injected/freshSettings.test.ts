import { type Engine } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import { type FreshSettings, watchFreshSettings } from './freshSettings.js';
import { whileIdle } from './whileIdle.js';

const setup = () => {
  const microphoneDeviceId: string | undefined = undefined;
  const audioOutputDeviceId: string | undefined = undefined;
  const latencyDevicePairKey: string | undefined = undefined;
  const audioDevices: { kind: string; deviceId: string; groupId: string }[] =
    [];
  const initial = {
    trackVolumes: { lead: 1, backing: 1, instrumental: 1, recording: 1 },
    metronomeEnabled: false,
    metronomeVolume: 0.5,
    tempoRatio: 1,
    spectrogramView: 'notes' as const,
    microphoneDeviceId,
    audioOutputDeviceId,
    latencyDevicePairKey,
    outputClosed: false,
    audioDevices,
    transport: {
      playing: false,
      recording: false,
      busy: false,
      buffering: false,
    },
  };
  const store = createStore(subscribeWithSelector(() => initial));
  let seek: () => void = () => undefined;
  const set = (changes: Partial<typeof initial>) => {
    store.setState(changes);
  };
  const setTrack = (
    track: keyof typeof initial.trackVolumes,
    volume: number,
  ) => {
    set({
      trackVolumes: { ...store.getState().trackVolumes, [track]: volume },
    });
  };
  const fake = {
    store: { get: store.getState, subscribe: store.subscribe },
    seeks: {
      subscribe: (listener: () => void) => {
        seek = listener;
        return () => {
          seek = () => undefined;
        };
      },
    },
    player: {
      setTrackVolume: setTrack,
      setMetronomeEnabled: (value: boolean) => set({ metronomeEnabled: value }),
      setMetronomeVolume: (value: number) => set({ metronomeVolume: value }),
      setTempoRatio: (value: number) => set({ tempoRatio: value }),
    },
    view: {
      setSpectrogramView: (value: typeof initial.spectrogramView) =>
        set({ spectrogramView: value }),
    },
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the test supplies the real store and only used ports
  const engine = fake as unknown as Engine;
  const saved: FreshSettings = store.getState();
  return { store, set, setTrack, engine, saved, seek: () => seek() };
};

describe('fresh measurement conditions', () => {
  it('preserves user changes, even when a value changes back, and restores untouched fields', () => {
    const stage = setup();
    const watch = watchFreshSettings(stage.engine, stage.saved);
    watch.apply(() => {
      stage.setTrack('lead', 0);
      stage.setTrack('backing', 0);
      stage.set({ tempoRatio: 0.75, metronomeEnabled: true });
    });
    stage.setTrack('lead', 0.4);
    stage.set({ tempoRatio: 0.5 });
    stage.set({ tempoRatio: 0.75 });
    expect(() => watch.assertStable()).toThrow('conditions changed');
    watch.restore();
    expect(stage.store.getState().trackVolumes.lead).toBeCloseTo(0.4);
    expect(stage.store.getState().trackVolumes.backing).toBe(1);
    expect(stage.store.getState().tempoRatio).toBe(0.75);
    expect(stage.store.getState().metronomeEnabled).toBe(false);
  });

  it('rejects a seek during the run and preserves a change before setup', () => {
    const stage = setup();
    const watch = watchFreshSettings(stage.engine, stage.saved);
    watch.apply(() => stage.set({ tempoRatio: 0.75 }));
    stage.seek();
    expect(() => watch.assertStable()).toThrow('conditions changed');
    watch.restore();
    const next = watchFreshSettings(stage.engine, stage.saved);
    stage.set({ tempoRatio: 0.5 });
    const applyTempo = () => stage.set({ tempoRatio: 0.75 });
    expect(() => next.apply(applyTempo)).toThrow('changed before');
    next.restore();
    expect(stage.store.getState().tempoRatio).toBe(0.5);
  });

  it('does not restore any settings while another player is active', () => {
    const stage = setup();
    const watch = watchFreshSettings(stage.engine, stage.saved);
    watch.apply(() => stage.setTrack('lead', 0));
    stage.set({
      transport: {
        playing: true,
        recording: false,
        busy: false,
        buffering: false,
      },
    });
    expect(() => watch.restore()).toThrow('trackVolumes.lead: 0 -> 1');
    expect(stage.store.getState().trackVolumes.lead).toBe(0);
  });

  it.each(['capture', 'output'])(
    'invalidates pending %s after a Stop transition and releases a late result',
    async () => {
      const stage = setup();
      const pending = Promise.withResolvers<{ close: () => void }>();
      let released = false;
      let nextEffect = false;
      const preparing = whileIdle(
        stage.engine,
        async () => pending.promise,
        (value) => value.close(),
      ).then(() => {
        nextEffect = true;
      });
      stage.set({
        transport: {
          playing: false,
          recording: false,
          busy: true,
          buffering: false,
        },
      });
      stage.set({
        transport: {
          playing: false,
          recording: false,
          busy: false,
          buffering: false,
        },
      });
      expect(nextEffect).toBe(false);
      pending.resolve({
        close: () => {
          released = true;
        },
      });
      await expect(preparing).rejects.toThrow('player changed');
      expect(released).toBe(true);
      expect(nextEffect).toBe(false);
    },
  );

  it('rejects a queued Stop even before its session transition is visible', async () => {
    const stage = setup();
    const pending = Promise.withResolvers<void>();
    let version = 0;
    const preparing = whileIdle(
      stage.engine,
      async () => pending.promise,
      undefined,
      () => version !== 0,
    );
    version += 1;
    pending.resolve();
    await expect(preparing).rejects.toThrow('player changed');
  });
});
