import { stemTypes } from '@musetric/audio/es';
import {
  type Engine,
  type EngineState,
  isPlaying,
  isRecording,
} from '@musetric/engine';

const tracks = [...stemTypes, 'recording'] as const;

export type FreshSettings = Pick<
  EngineState,
  | 'trackVolumes'
  | 'metronomeEnabled'
  | 'metronomeVolume'
  | 'tempoRatio'
  | 'spectrogramView'
>;

const unrestoredSettings = (
  engine: Engine,
  saved: FreshSettings,
  changed: Set<string>,
) => {
  const state = engine.store.get();
  const fields = [
    ...tracks.map((track) => ({
      name: track,
      label: `trackVolumes.${track}`,
      current: state.trackVolumes[track],
      previous: saved.trackVolumes[track],
    })),
    ...(
      [
        'metronomeEnabled',
        'metronomeVolume',
        'tempoRatio',
        'spectrogramView',
      ] as const
    ).map((name) => ({
      name,
      label: name,
      current: state[name],
      previous: saved[name],
    })),
  ];
  return fields
    .filter(
      (field) => !changed.has(field.name) && field.current !== field.previous,
    )
    .map(
      (field) =>
        `${field.label}: ${String(field.current)} -> ${String(field.previous)}`,
    );
};

export const watchFreshSettings = (engine: Engine, saved: FreshSettings) => {
  const changed = new Set<string>();
  let writing = false;
  let applied = false;
  let invalid = false;
  const mark = (name: string) => {
    if (!writing) changed.add(name);
  };
  const invalidate = () => {
    if (!writing) invalid = true;
  };
  const unsubscribe = [
    ...tracks.map((track) =>
      engine.store.subscribe(
        (state) => state.trackVolumes[track],
        () => mark(track),
      ),
    ),
    engine.store.subscribe(
      (state) => state.metronomeEnabled,
      () => mark('metronomeEnabled'),
    ),
    engine.store.subscribe(
      (state) => state.metronomeVolume,
      () => mark('metronomeVolume'),
    ),
    engine.store.subscribe(
      (state) => state.tempoRatio,
      () => mark('tempoRatio'),
    ),
    engine.store.subscribe(
      (state) => state.spectrogramView,
      () => mark('spectrogramView'),
    ),
    engine.store.subscribe((state) => state.microphoneDeviceId, invalidate),
    engine.store.subscribe((state) => state.audioOutputDeviceId, invalidate),
    engine.store.subscribe((state) => state.latencyDevicePairKey, invalidate),
    engine.store.subscribe((state) => state.outputClosed, invalidate),
    engine.store.subscribe(
      (state) =>
        state.audioDevices
          .map(
            (device) => `${device.kind}:${device.deviceId}:${device.groupId}`,
          )
          .join('|'),
      invalidate,
    ),
    engine.seeks.subscribe(invalidate),
  ];
  return {
    apply: (set: () => void) => {
      if (changed.size > 0 || invalid)
        throw new Error('Settings changed before the fresh take');
      writing = true;
      try {
        applied = true;
        set();
      } finally {
        writing = false;
      }
    },
    assertStable: () => {
      if (invalid || [...changed].some((name) => name !== 'spectrogramView')) {
        throw new Error('The fresh take conditions changed');
      }
    },
    restore: () => {
      for (const off of unsubscribe) off();
      if (!applied) return;
      if (isPlaying(engine.store.get()) || isRecording(engine.store.get())) {
        const remaining = unrestoredSettings(engine, saved, changed);
        throw new Error(
          `Fresh measurement interrupted while player active; settings to restore after Stop: ${remaining.length ? remaining.join(', ') : 'none'}`,
        );
      }
      for (const track of tracks) {
        if (!changed.has(track))
          engine.player.setTrackVolume(track, saved.trackVolumes[track]);
      }
      if (!changed.has('metronomeEnabled'))
        engine.player.setMetronomeEnabled(saved.metronomeEnabled);
      if (!changed.has('metronomeVolume'))
        engine.player.setMetronomeVolume(saved.metronomeVolume);
      if (!changed.has('tempoRatio'))
        engine.player.setTempoRatio(saved.tempoRatio);
      if (!changed.has('spectrogramView'))
        engine.view.setSpectrogramView(saved.spectrogramView);
    },
  };
};
