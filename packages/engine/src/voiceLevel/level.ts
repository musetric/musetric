export const takeLoudnessDb = -16.5;
export const floorSeconds = 1.5;
export const singingSeconds = 8;
export const leastSungSeconds = 3;
export const quietRoomDb = 20;
export const leastGainDb = -20;
export const mostGainDb = 45;
export const phoneMicrophoneGainDb = 25;
export const takeHeadroomDb = 12;

export const gainOfDb = (db: number) => 10 ** (db / 20);

export const writtenGainOf = (gainDb: number) =>
  gainOfDb(gainDb - takeHeadroomDb);

export type HeardVoice = {
  floorDb: number;
  loudnessDb?: number;
  overFloorDb?: number;
  sungSeconds: number;
  singingSeconds: number;
  lostSeconds: number;
};

export type VoiceLevelMeasure =
  | { kind: 'short'; sungSeconds: number; singingSeconds: number }
  | {
      kind: 'measured';
      gainDb: number;
      wantedGainDb: number;
      overFloorDb: number;
    };

export const measureVoiceLevel = (heard: HeardVoice): VoiceLevelMeasure => {
  const { loudnessDb, overFloorDb, sungSeconds } = heard;
  if (
    sungSeconds < leastSungSeconds ||
    loudnessDb === undefined ||
    overFloorDb === undefined
  ) {
    return { kind: 'short', sungSeconds, singingSeconds: heard.singingSeconds };
  }
  const wantedGainDb = takeLoudnessDb - loudnessDb;
  return {
    kind: 'measured',
    gainDb: Math.min(mostGainDb, Math.max(leastGainDb, wantedGainDb)),
    wantedGainDb,
    overFloorDb,
  };
};

const meterScale = 8;

export const meterLevelOf = (rms: number, gainDb: number) =>
  Math.min(1, rms * gainOfDb(gainDb) * meterScale);

export const usualSingingMeterLevel = meterLevelOf(
  Math.SQRT1_2,
  takeLoudnessDb,
);
