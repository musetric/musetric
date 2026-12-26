import { type api } from '@musetric/api';
import {
  clampGainDb,
  heardBlockSeconds,
  type HeardRun,
  hearLeadUnder,
  isOverloaded,
  judgeTakeLoudness,
  type TakeLoudness,
} from '@musetric/engine';
import { type VoiceHandle } from './voiceHandle.js';

const firstToldSeconds = 2;
const glideSeconds = 0.8;
const nobodySeconds = 5;
const noisyShare = 0.15;

export type UnheardVoice = 'silent' | 'noisy';

const nameUnheard = (judged: TakeLoudness): UnheardVoice =>
  judged.sungSeconds >= judged.leadSeconds * noisyShare ? 'noisy' : 'silent';

export type SungSong = {
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
};

export type MissedVoice = 'short' | 'broken' | UnheardVoice;

export type FoundVoice = { missed: MissedVoice } | { offsetDb: number };

export const findVoice = (
  song: SungSong,
  runs: HeardRun[],
  gainDb: number,
): FoundVoice => {
  if (isOverloaded(runs, gainDb)) {
    return { missed: 'broken' };
  }
  const judged = judgeTakeLoudness(
    hearLeadUnder(runs, song.lead, song.songGainDb),
  );
  return (
    judged.offset ?? {
      missed: judged.heldSeconds > 0 ? 'short' : nameUnheard(judged),
    }
  );
};

export type VoiceFinder = (
  run: HeardRun,
  gainDb: number,
  shown: VoiceHandle,
) => VoiceHandle | UnheardVoice;

export const createVoiceFinder = (song: SungSong): VoiceFinder => {
  let blocks = 0;
  return (run, gainDb, shown) => {
    const passed = (run.lufs.length - blocks) * heardBlockSeconds;
    blocks = run.lufs.length;
    const judged = judgeTakeLoudness(
      hearLeadUnder([run], song.lead, song.songGainDb),
      firstToldSeconds,
    );
    const { offset, leadSeconds, heldSeconds } = judged;
    if (heldSeconds === 0 && leadSeconds >= nobodySeconds) {
      return nameUnheard(judged);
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
