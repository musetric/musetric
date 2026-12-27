import {
  type VoiceCloseness,
  isTryRunning,
  type VoiceStretch,
} from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type PieceSpan } from '../piece/pieceModel.js';

const leastSound = 0.004;
const leastLoudest = 0.05;

export type VoiceBar = {
  peak: number;
  closeness?: VoiceCloseness;
};

export type VoiceBars = {
  loudest: number;
  sungTo: number;
  read: (from: number, to: number) => VoiceBar;
};

const findCloseness = (
  stretches: readonly VoiceStretch[],
  time: number,
): VoiceCloseness | undefined =>
  stretches.find(({ start, end }) => time >= start && time < end)?.closeness;

export const readVoiceBars = (piece: PieceSpan): VoiceBars | undefined => {
  const wave = engine.project.voiceWave.read();
  if (!wave) {
    return undefined;
  }
  const { stepSeconds, peaks } = wave;
  const state = engine.store.get();
  const stretches = (state.judgedVoice?.stretches ?? []).filter(
    ({ start, end }) => end > piece.from && start < piece.to,
  );
  const lastSung = peaks
    .subarray(
      Math.floor(piece.from / stepSeconds),
      Math.ceil(piece.to / stepSeconds),
    )
    .findLastIndex((peak) => peak > leastSound);
  if (lastSung < 0) {
    return undefined;
  }
  return {
    loudest: peaks.reduce((most, peak) => Math.max(most, peak), leastLoudest),
    sungTo: isTryRunning(state)
      ? piece.from + (lastSung + 1) * stepSeconds
      : Infinity,
    read: (from, to) => {
      const first = Math.max(0, Math.floor(from / stepSeconds));
      const last = Math.max(first + 1, Math.ceil(to / stepSeconds));
      return {
        peak: peaks
          .subarray(first, last)
          .reduce((most, peak) => Math.max(most, peak), 0),
        closeness: findCloseness(stretches, (from + to) / 2),
      };
    },
  };
};
