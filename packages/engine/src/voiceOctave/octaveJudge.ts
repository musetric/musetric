import { pitchStepSeconds } from '@musetric/spectrogram';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { type OctaveHint } from '../state.js';

const windowSeconds = 20;
const leastSungSeconds = 4;
const leastShare = 0.75;
const nearSemitones = 3;
const mostInTuneShare = 0.15;
const goesOnSeconds = 2;
const roundingSeconds = 1e-6;

type SungDistance = {
  heardAt: number;
  semitones: number;
  seconds: number;
};

const sumSeconds = (distances: readonly SungDistance[]): number =>
  distances.reduce((sum, distance) => sum + distance.seconds, 0);

const shareNear = (
  distances: readonly SungDistance[],
  semitones: number,
): number =>
  sumSeconds(
    distances.filter(
      (distance) => Math.abs(distance.semitones - semitones) <= nearSemitones,
    ),
  ) / sumSeconds(distances);

const takeLast = (
  distances: readonly SungDistance[],
  seconds: number,
): SungDistance[] => {
  let left = seconds;
  const from = distances.findLastIndex((distance) => {
    left -= distance.seconds;
    return left <= roundingSeconds;
  });
  return distances.slice(Math.max(0, from));
};

export type OctaveJudge = {
  hear: (
    sung: SungPitch,
    lead: readonly number[],
  ) => OctaveHint['octave'] | undefined;
};

export const createOctaveJudge = (): OctaveJudge => {
  let distances: SungDistance[] = [];
  let heardAt = 0;
  let endedAt = 0;

  const judge = (): OctaveHint['octave'] | undefined => {
    if (
      sumSeconds(distances) < leastSungSeconds - roundingSeconds ||
      shareNear(distances, 0) >= mostInTuneShare
    ) {
      return undefined;
    }
    const last = takeLast(distances, leastSungSeconds);
    if (shareNear(last, -12) >= leastShare) return -1;
    return shareNear(last, 12) >= leastShare ? 1 : undefined;
  };

  return {
    hear: (sung, lead) => {
      const { startSeconds, stepSeconds, semitones } = sung;
      const gap = startSeconds - endedAt;
      heardAt += gap > 0 && gap < goesOnSeconds ? gap : 0;
      semitones.forEach((semitone, index) => {
        const seconds = startSeconds + index * stepSeconds;
        const cents = lead[Math.round(seconds / pitchStepSeconds)] ?? 0;
        if (semitone > 0 && cents > 0) {
          distances.push({
            heardAt: heardAt + index * stepSeconds,
            semitones: semitone - cents / 100,
            seconds: stepSeconds,
          });
        }
      });
      const long = semitones.length * stepSeconds;
      heardAt += long;
      endedAt = startSeconds + long;
      distances = distances.filter(
        (distance) => distance.heardAt >= heardAt - windowSeconds,
      );
      return judge();
    },
  };
};
