export const voiceWithoutLeadDb = -16.5;
export const floorSeconds = 1.5;
export const singingSeconds = 8;
export const leastSungSeconds = 3;
export const quietRoomDb = 20;
export const leastGainDb = -20;
export const mostGainDb = 45;
export const phoneMicrophoneGainDb = 18;
export const takeHeadroomDb = 12;

export const gainOfDb = (db: number) => 10 ** (db / 20);

export const writtenGainOf = (gainDb: number) =>
  gainOfDb(gainDb - takeHeadroomDb);

const wantedGainDb = (voiceDb: number, leadDb: number | undefined) =>
  (leadDb ?? voiceWithoutLeadDb) - voiceDb;

const clampGainDb = (gainDb: number) =>
  Math.min(mostGainDb, Math.max(leastGainDb, gainDb));

export type KeptVoice = { voiceDb?: number; asideDb?: number };

export type StandingVoice = { gainDb: number; asideDb: number };

export const standVoice = (
  kept: KeptVoice,
  unsetGainDb: number,
  leadDb: number | undefined,
): StandingVoice => {
  const { voiceDb, asideDb = 0 } = kept;
  const besideGainDb =
    voiceDb === undefined ? unsetGainDb : wantedGainDb(voiceDb, leadDb);
  const gainDb = clampGainDb(besideGainDb + asideDb);
  return { gainDb, asideDb: gainDb - besideGainDb };
};

export const canGiveGain = (gainDb: number) =>
  gainDb >= leastGainDb && gainDb <= mostGainDb;

export const isAtGainLimit = (gainDb: number) =>
  gainDb <= leastGainDb || gainDb >= mostGainDb;

export const voiceDbAt = (gainDb: number, leadDb: number | undefined) =>
  (leadDb ?? voiceWithoutLeadDb) - gainDb;

export type HeardVoice = {
  floorDb: number;
  loudnessDb?: number;
  overFloorDb?: number;
  sungSeconds: number;
  singingSeconds: number;
  lostSeconds: number;
};

export type SungLead = {
  leadDb: number | undefined;
  offsetDb: number;
};

export type VoiceLevelMeasure =
  | { kind: 'short'; sungSeconds: number; singingSeconds: number }
  | {
      kind: 'measured';
      voiceDb: number;
      offDb: number;
      overFloorDb: number;
    };

export const measureVoiceLevel = (
  heard: HeardVoice,
  lead: SungLead,
): VoiceLevelMeasure => {
  const { loudnessDb, overFloorDb, sungSeconds } = heard;
  if (
    sungSeconds < leastSungSeconds ||
    loudnessDb === undefined ||
    overFloorDb === undefined
  ) {
    return { kind: 'short', sungSeconds, singingSeconds: heard.singingSeconds };
  }
  const voiceDb = loudnessDb - lead.offsetDb;
  return {
    kind: 'measured',
    voiceDb,
    offDb: standVoice({ voiceDb }, 0, lead.leadDb).asideDb,
    overFloorDb,
  };
};

const meterScale = 8;

export const meterLevelOf = (
  rms: number,
  gainDb: number,
  leadDb: number | undefined,
) => {
  const besideLeadDb = gainDb - wantedGainDb(voiceWithoutLeadDb, leadDb);
  return Math.min(1, rms * gainOfDb(besideLeadDb) * meterScale);
};

export const usualSingingMeterLevel = meterLevelOf(
  Math.SQRT1_2,
  voiceWithoutLeadDb,
  undefined,
);
