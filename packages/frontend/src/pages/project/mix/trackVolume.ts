import { type StemType } from '@musetric/audio';
import { createPointerDrag } from '@musetric/interaction';
import { type RefObject, useEffect } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playCrossedTick, playHaptic } from '../haptics.js';
import {
  type VolumeDrag,
  volumeFullPercent,
  volumeMostPercent,
  type VolumeStop,
  volumeTickEvery,
} from './volumeStop.js';

const tapDistance = 8;
const mouseLockDistance = 4;
const fingerSpeed = 2;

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
  stop: VolumeStop,
): (() => void) => {
  const readPercent = () =>
    Math.round(engine.store.get().trackVolumes[track] * volumeFullPercent);
  const pointerDrag = createPointerDrag(element, (press) => {
    const startPercent = readPercent();
    const cell = element.getBoundingClientRect();
    const overFull =
      ((press.clientX - cell.left) / cell.width) * volumeMostPercent >
      volumeFullPercent;
    const byFinger = press.pointerType === 'touch';
    const lockDistance = byFinger ? tapDistance : mouseLockDistance;
    const percentPerPixel =
      ((byFinger ? fingerSpeed : 1) * volumeMostPercent) / cell.width;
    let tapped = true;
    let lockX = press.clientX;
    let drag: VolumeDrag | undefined = undefined;
    return {
      move: (event) => {
        const x = event.clientX - press.clientX;
        const y = event.clientY - press.clientY;
        tapped &&= Math.hypot(x, y) < tapDistance;
        if (drag === undefined) {
          if (Math.abs(x) < lockDistance) {
            return;
          }
          tapped = false;
          lockX = event.clientX;
          drag = stop.begin(startPercent, overFull);
          engine.player.rememberTrackVolume(track);
        }
        const asked = startPercent + (event.clientX - lockX) * percentPerPixel;
        const percent = Math.round(
          drag(asked, (asked - volumeFullPercent) / percentPerPixel),
        );
        playVolumeTick(readPercent(), percent);
        engine.player.setTrackVolume(track, percent / volumeFullPercent);
      },
      end: () => {
        if (tapped && !(overFull && stop.answerTap())) {
          stop.rest();
          toggleMute(track);
        }
        stop.release();
      },
      cancel: () => {
        if (drag !== undefined) {
          engine.player.setTrackVolume(track, startPercent / volumeFullPercent);
        }
        stop.release();
      },
    };
  });
  return pointerDrag.dispose;
};

export const useTrackVolumePress = (
  elementRef: RefObject<HTMLElement | null>,
  target: TrackVolumeTarget,
  stop: VolumeStop,
  disabled: boolean,
) => {
  const track = getTrackKey(target);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || disabled) return;
    return subscribeTrackVolumePress(element, track, stop);
  }, [elementRef, track, stop, disabled]);
};
