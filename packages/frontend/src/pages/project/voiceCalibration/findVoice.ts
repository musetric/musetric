import { type api } from '@musetric/api';
import {
  clampGainDb,
  heardBlockSeconds,
  type HeardRun,
  hearLeadUnder,
  isOverloaded,
  judgeTakeLoudness,
} from '@musetric/engine';
import { type VoiceHandle } from './voiceHandle.js';

const firstToldSeconds = 2;
const glideSeconds = 0.8;
const nobodySeconds = 5;

export type SungSong = {
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
};

export type MissedVoice = 'short' | 'silent' | 'broken';

export type FoundVoice = { missed: MissedVoice } | { offsetDb: number };

export const findVoice = (
  song: SungSong,
  runs: HeardRun[],
  gainDb: number,
): FoundVoice => {
  if (isOverloaded(runs, gainDb)) {
    return { missed: 'broken' };
  }
  const { offset, heldSeconds } = judgeTakeLoudness(
    hearLeadUnder(runs, song.lead, song.songGainDb),
  );
  return offset ?? { missed: heldSeconds > 0 ? 'short' : 'silent' };
};

export type VoiceFinder = (
  run: HeardRun,
  gainDb: number,
  shown: VoiceHandle,
) => VoiceHandle | 'nobody';

export const createVoiceFinder = (song: SungSong): VoiceFinder => {
  let blocks = 0;
  return (run, gainDb, shown) => {
    const passed = (run.lufs.length - blocks) * heardBlockSeconds;
    blocks = run.lufs.length;
    const { offset, leadSeconds, heldSeconds } = judgeTakeLoudness(
      hearLeadUnder([run], song.lead, song.songGainDb),
      firstToldSeconds,
    );
    if (heldSeconds === 0 && leadSeconds >= nobodySeconds) {
      return 'nobody';
    }
    if (!offset) {
      return shown;
    }
    const foundDb = gainDb - offset.offsetDb;
    const shownDb = shown.markDb ?? shown.gainDb;
    const markDb =
      foundDb + (shownDb - foundDb) * Math.exp(-passed / glideSeconds);
    return { gainDb: clampGainDb(markDb), markDb };
  };
};
