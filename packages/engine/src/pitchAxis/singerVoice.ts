import {
  getSpanSize,
  type PitchSpan,
  readPitchCourse,
} from '@musetric/spectrogram';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying, type VoiceBeyond } from '../state.js';
import { type SungPitch } from './axis.cross.js';
import {
  movePitchOpening,
  openPitchSpan,
  type PitchReach,
} from './opening.cross.js';
import { type EnginePitchAxis } from './pageAxis.js';
import { createSingerReachMeter } from './singerReach.js';

const heldOpenMs = 5000;
const beyondShownMs = 400;
const leastWiderSemitones = 0.25;
const leastRoomSemitones = 0.5;

const closed: PitchReach = { low: 0, high: 0 };

const findMiddle = (semitones: number[]): number => {
  const sung = semitones
    .filter((semitone) => semitone > 0)
    .sort((first, second) => first - second);
  return sung[Math.floor(sung.length / 2)];
};

const findBeyond = (
  semitone: number,
  span: PitchSpan,
): VoiceBeyond | undefined => {
  if (semitone > span.high) return 'above';
  return semitone < span.low ? 'below' : undefined;
};

export type SingerVoice = {
  hear: (sung: SungPitch) => void;
};

export type CreateSingerVoiceOptions = {
  store: Store<EngineStoreState>;
  pitchAxis: EnginePitchAxis;
};

export const createSingerVoice = (
  options: CreateSingerVoiceOptions,
): SingerVoice => {
  const { store, pitchAxis } = options;
  const meter = createSingerReachMeter();
  let closeTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  let beyondTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  const readReach = (): PitchReach => {
    const { voiceOpening } = store.get();
    return voiceOpening
      ? { low: voiceOpening.low.to, high: voiceOpening.high.to }
      : closed;
  };
  const moveTo = (reach: PitchReach) => {
    store.update((state) => {
      state.voiceOpening = movePitchOpening(
        state.voiceOpening,
        reach,
        readEpochMs(),
      );
    });
  };
  const holdOpen = () => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      moveTo(closed);
    }, heldOpenMs);
  };

  const openFor = (reach: PitchReach, room: number) => {
    const open = readReach();
    const wider = {
      low: Math.max(open.low, Math.min(room, reach.low)),
      high: Math.max(open.high, Math.min(room, reach.high)),
    };
    if (
      wider.low - open.low > leastWiderSemitones ||
      wider.high - open.high > leastWiderSemitones
    ) {
      moveTo(wider);
    }
    holdOpen();
  };

  const showBeyond = (beyond: VoiceBeyond | undefined) => {
    clearTimeout(beyondTimer);
    if (store.get().voiceBeyond !== beyond) {
      store.update((state) => {
        state.voiceBeyond = beyond;
      });
    }
  };
  const tellBeyond = (beyond: VoiceBeyond | undefined) => {
    if (!beyond) return;
    showBeyond(beyond);
    beyondTimer = setTimeout(() => {
      showBeyond(undefined);
    }, beyondShownMs);
  };

  store.subscribe(isPlaying, (playing) => {
    const open = readReach();
    if (!playing) {
      clearTimeout(closeTimer);
      showBeyond(undefined);
    } else if (open.low > 0 || open.high > 0) {
      holdOpen();
    }
  });

  return {
    hear: (sung) => {
      const state = store.get();
      if (state.spectrogramView !== 'notes' || !isPlaying(state)) return;
      const { mostSize } = pitchAxis.readAxis();
      const place = readPitchCourse(state.notesCourse, sung.startSeconds);
      const reach = meter.hear(sung, place);
      const semitone = findMiddle(sung.semitones);
      if (mostSize === undefined) {
        if (!state.asideSpan) {
          tellBeyond(findBeyond(semitone, pitchAxis.readStoredSpan()));
        }
        return;
      }
      if (reach) {
        openFor(reach, mostSize - getSpanSize(place));
      }
      const opened = openPitchSpan(place, readReach(), mostSize);
      if (mostSize - getSpanSize(opened) < leastRoomSemitones) {
        tellBeyond(findBeyond(semitone, opened));
      }
    },
  };
};
