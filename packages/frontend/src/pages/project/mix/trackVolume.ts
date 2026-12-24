import { type StemType } from '@musetric/audio';
import { createPointerDrag } from '@musetric/interaction';
import { type RefObject, useEffect } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playCrossedTick, playHaptic } from '../haptics.js';

const tapDistance = 8;

export const volumeFullPercent = 100;
export const volumeTickEvery = 10;
const volumeMajorTickEvery = 50;

export const playVolumeTick = (from: number, to: number) => {
  playCrossedTick(
    from,
    to,
    volumeTickEvery,
    (tick) => tick % volumeMajorTickEvery === 0,
  );
};

export type TrackVolumeTarget =
  | {
      kind: 'stem';
      stemType: StemType;
    }
  | {
      kind: 'recording';
    };

export const tracks: readonly TrackVolumeTarget[] = [
  { kind: 'stem', stemType: 'instrumental' },
  { kind: 'stem', stemType: 'backing' },
  { kind: 'stem', stemType: 'lead' },
  { kind: 'recording' },
];

type TrackKey = StemType | 'recording';

export const getTrackKey = (target: TrackVolumeTarget): TrackKey =>
  target.kind === 'recording' ? target.kind : target.stemType;

export const setTrackVolume = (target: TrackVolumeTarget, value: number) => {
  engine.player.setTrackVolume(getTrackKey(target), value);
};

export const rememberTrackVolume = (target: TrackVolumeTarget) => {
  engine.player.rememberTrackVolume(getTrackKey(target));
};

const toggleMute = (track: TrackKey) => {
  playHaptic('detent');
  engine.player.toggleTrackMute(track);
};

export const toggleTrackMute = (target: TrackVolumeTarget) => {
  toggleMute(getTrackKey(target));
};

export const useTrackVolume = (target: TrackVolumeTarget) =>
  useEngineStore((state) => state.trackVolumes[getTrackKey(target)]);

export const subscribeTrackVolumePress = (
  element: HTMLElement,
  track: TrackKey,
): (() => void) => {
  const readPercent = () =>
    Math.round(engine.store.get().trackVolumes[track] * volumeFullPercent);
  const drag = createPointerDrag(element, (press) => {
    const startPercent = readPercent();
    let tapped = true;
    let lockX: number | undefined = undefined;
    return {
      move: (event) => {
        const x = event.clientX - press.clientX;
        const y = event.clientY - press.clientY;
        tapped &&= Math.hypot(x, y) < tapDistance;
        if (lockX === undefined) {
          if (Math.abs(x) < tapDistance) {
            return;
          }
          lockX = event.clientX;
          engine.player.rememberTrackVolume(track);
        }
        const { width } = element.getBoundingClientRect();
        const offset =
          ((2 * (event.clientX - lockX)) / width) * volumeFullPercent;
        const percent = Math.round(
          Math.min(Math.max(startPercent + offset, 0), volumeFullPercent),
        );
        playVolumeTick(readPercent(), percent);
        engine.player.setTrackVolume(track, percent / volumeFullPercent);
      },
      end: () => {
        if (tapped) {
          toggleMute(track);
        }
      },
      cancel: () => {
        if (lockX !== undefined) {
          engine.player.setTrackVolume(track, startPercent / volumeFullPercent);
        }
      },
    };
  });
  return drag.dispose;
};

export const useTrackVolumePress = (
  elementRef: RefObject<HTMLElement | null>,
  target: TrackVolumeTarget,
  disabled: boolean,
) => {
  const track = getTrackKey(target);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || disabled) return;
    return subscribeTrackVolumePress(element, track);
  }, [elementRef, track, disabled]);
};
