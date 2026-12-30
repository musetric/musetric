import { type api } from '@musetric/api';
import {
  clampGainDb,
  goalOverSingerDb,
  heardBlockSeconds,
  type HeardRun,
  hearLeadUnder,
  isOverloaded,
  leastFarSeconds,
  measureSinging,
  mostGainDb,
  type SungLoudness,
} from '@musetric/engine';
import { type VoiceHandle } from './voiceHandle.js';

const firstGlideSeconds = 0.2;
const glideSeconds = 0.8;
const surerSeconds = 5;
const nobodySeconds = 5;
const noisyShare = 0.15;
const noisyRoomDb = -50;
const leastHeldSeconds = 2;
const songLeftShare = 0.4;
const loudRoomDb = 8;

const isOutOfReach = (heard: SungLoudness, gainDb: number): boolean =>
  heard.offsetDb !== undefined &&
  gainDb - heard.offsetDb - goalOverSingerDb > mostGainDb;

export type UnheardVoice = 'silent' | 'noisy';

const nameUnheard = (heard: SungLoudness, gainDb: number): UnheardVoice => {
  const { leadSeconds, sungSeconds, roomDb } = heard;
  if (isOutOfReach(heard, gainDb)) {
    return 'silent';
  }
  return sungSeconds >= leadSeconds * noisyShare ||
    roomDb - gainDb >= noisyRoomDb
    ? 'noisy'
    : 'silent';
};

export type SungSong = {
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
};

const listenTo = (song: SungSong, runs: HeardRun[]): SungLoudness =>
  measureSinging(hearLeadUnder(runs, song.lead, song.songGainDb));

const isLeftOfSong = (heard: SungLoudness): boolean => {
  const { leadSeconds, sungSeconds, heldSeconds } = heard;
  return (
    heldSeconds < leastHeldSeconds && sungSeconds < leadSeconds * songLeftShare
  );
};

export type VoiceAdvice = 'close' | 'room' | 'little';

export type FoundVoice = { sungSeconds: number } & (
  { missed: UnheardVoice } | { offsetDb: number; advice?: VoiceAdvice }
);

export type SungInto = {
  gainDb: number;
  onSpeaker: boolean;
};

export const findVoice = (
  song: SungSong,
  runs: HeardRun[],
  into: SungInto,
): FoundVoice => {
  const { gainDb, onSpeaker } = into;
  const heard = listenTo(song, runs);
  const { offsetDb, overRoomDb = Infinity, sungSeconds, sure } = heard;
  if (
    !sure ||
    offsetDb === undefined ||
    isOutOfReach(heard, gainDb) ||
    (onSpeaker && isLeftOfSong(heard))
  ) {
    return { sungSeconds, missed: nameUnheard(heard, gainDb) };
  }
  const findAdvice = (): VoiceAdvice | undefined => {
    if (isOverloaded(runs, gainDb)) {
      return 'close';
    }
    if (overRoomDb < loudRoomDb) {
      return 'room';
    }
    return sungSeconds < leastFarSeconds ? 'little' : undefined;
  };
  return { sungSeconds, offsetDb, advice: findAdvice() };
};

export type LiveVoice = {
  finding: VoiceHandle;
  doubt?: UnheardVoice;
};

export type VoiceFinder = (
  run: HeardRun,
  gainDb: number,
  shown: VoiceHandle,
) => LiveVoice;

export const createVoiceFinder = (song: SungSong): VoiceFinder => {
  let blocks = 0;
  let surely = false;
  return (run, gainDb, shown) => {
    const passed = (run.lufs.length - blocks) * heardBlockSeconds;
    blocks = run.lufs.length;
    const heard = listenTo(song, [run]);
    const { offsetDb, leadSeconds, sungSeconds } = heard;
    const outOfReach = isOutOfReach(heard, gainDb);
    surely ||= heard.sure && !outOfReach;
    const doubt =
      !surely && leadSeconds >= nobodySeconds
        ? nameUnheard(heard, gainDb)
        : undefined;
    if (offsetDb === undefined || outOfReach) {
      return { finding: shown, doubt };
    }
    const foundDb = gainDb - offsetDb;
    const shownDb = shown.markDb ?? shown.gainDb;
    const sure = Math.min(1, sungSeconds / surerSeconds);
    const glide = firstGlideSeconds + (glideSeconds - firstGlideSeconds) * sure;
    const markDb = foundDb + (shownDb - foundDb) * Math.exp(-passed / glide);
    return { finding: { gainDb: clampGainDb(markDb), markDb }, doubt };
  };
};
