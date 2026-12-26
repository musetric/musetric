import { clampGainDb, type VoiceLevelState } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';

export const wholeDb = (db: number) => Math.round(db) || 0;

export type VoiceHandle = {
  gainDb: number;
  markDb?: number;
};

export type TurnedHandle = {
  hand?: number;
  finding?: VoiceHandle;
};

export const getVoiceHandle = (
  turned: TurnedHandle,
  voiceLevel: VoiceLevelState,
): VoiceHandle => {
  const { hand, finding } = turned;
  const { gainDb, singerGainDb } = voiceLevel;
  const found = finding ?? { gainDb, markDb: singerGainDb };
  return { ...found, gainDb: hand ?? found.gainDb };
};

export const getMark = (markDb: number | undefined): number | undefined =>
  markDb === undefined ? undefined : wholeDb(clampGainDb(markDb));

export const getBesideDb = (handle: VoiceHandle): number | undefined =>
  handle.markDb === undefined
    ? undefined
    : wholeDb(handle.gainDb) - wholeDb(handle.markDb);

export const turnHandle = (
  gainDb: number,
  finding: VoiceHandle | undefined,
): number | undefined => {
  const { voiceLevel } = engine.store.get();
  const { singerGainDb } = voiceLevel;
  const { gainDb: foundDb, markDb } = getVoiceHandle({ finding }, voiceLevel);
  const homeDb = getMark(markDb) ?? wholeDb(foundDb);
  const hand = gainDb === homeDb ? undefined : gainDb;
  if (!finding && singerGainDb !== undefined) {
    engine.voiceLevel.setGain(hand ?? singerGainDb);
  }
  return hand;
};

export const keepHand = (hand: number | undefined): void => {
  if (hand !== undefined) {
    engine.voiceLevel.setGain(hand);
  }
};
