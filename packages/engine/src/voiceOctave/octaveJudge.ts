import { pitchStepSeconds } from '@musetric/spectrogram';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { nearOctaveCents } from '../places/pitch.es.js';
import { type VoiceOctave } from '../state.js';

const leastHeardSeconds = 3;
const changeRatio = 1.5;
const leastSungShare = 0.4;
const leastShare = 0.75;
const nearSemitones = nearOctaveCents / 100;
const longestRestSeconds = 2;
const roundingSeconds = 1e-6;
const octaves: readonly VoiceOctave[] = [-1, 0, 1];

type SungDistance = {
  heardAt: number;
  semitones: number;
  seconds: number;
};

export type OctaveJudge = {
  heardSeconds: number;
  hear: (sung: SungPitch, lead: readonly number[]) => VoiceOctave | undefined;
};

export const createOctaveJudge = (
  heardSeconds = leastHeardSeconds,
): OctaveJudge => {
  let distances: SungDistance[] = [];
  let heardAt = 0;
  let endedAt = 0;
  let answer: VoiceOctave | undefined = undefined;

  const findLast = (lastSeconds: number): SungDistance[] | undefined => {
    let sungSeconds = 0;
    const from = distances.findLastIndex((distance) => {
      sungSeconds += distance.seconds;
      return (
        sungSeconds >= leastSungShare * lastSeconds - roundingSeconds &&
        heardAt - distance.heardAt >= lastSeconds - roundingSeconds
      );
    });
    return from < 0 ? undefined : distances.slice(from);
  };

  const isSungIn = (octave: VoiceOctave): boolean => {
    const changes = answer !== undefined && answer !== octave;
    const last = findLast(changes ? changeRatio * heardSeconds : heardSeconds);
    if (!last) return false;
    const near = last.filter(
      (distance) => Math.abs(distance.semitones - 12 * octave) <= nearSemitones,
    );
    return near.length >= leastShare * last.length;
  };

  return {
    heardSeconds,
    hear: (sung, lead) => {
      const { startSeconds, stepSeconds, semitones } = sung;
      const rest = startSeconds - endedAt;
      heardAt += Math.min(longestRestSeconds, Math.max(0, rest));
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
      distances = findLast(changeRatio * heardSeconds) ?? distances;
      const octave = octaves.find(isSungIn);
      answer = octave ?? answer;
      return octave;
    },
  };
};
