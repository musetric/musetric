import { type PitchSpan } from '@musetric/spectrogram';
import { type SungPitch } from './axis.cross.js';
import { type PitchReach } from './opening.cross.js';

const keptSeconds = 1;
const jumpSeconds = 0.5;
const leastOutsideSeconds = 0.25;
const mostOutsideSeconds = 0.5;
const leastVoiced = 6;
const trimShare = 0.1;
const edgeSemitones = 0.5;
const marginSemitones = 1.5;

type SungFrame = {
  seconds: number;
  semitone: number;
};

const listSungFrames = (sung: SungPitch): SungFrame[] =>
  sung.semitones.flatMap((semitone, index) =>
    semitone > 0
      ? [{ seconds: sung.startSeconds + index * sung.stepSeconds, semitone }]
      : [],
  );

const isOutside = (semitone: number, place: PitchSpan): boolean =>
  semitone < place.low + edgeSemitones || semitone > place.high - edgeSemitones;

const reachOver = (semitones: number): number =>
  semitones > 0 ? semitones + marginSemitones : 0;

export type SingerReachMeter = {
  hear: (sung: SungPitch, place: PitchSpan) => PitchReach | undefined;
};

export const createSingerReachMeter = (): SingerReachMeter => {
  let recent: SungFrame[] = [];
  let outsideSeconds = 0;

  const forget = () => {
    recent = [];
    outsideSeconds = 0;
  };

  const measure = (place: PitchSpan): PitchReach | undefined => {
    const sorted = recent
      .map((frame) => frame.semitone)
      .sort((first, second) => first - second);
    const lowest = sorted[Math.floor(sorted.length * trimShare)];
    const highest = sorted[Math.ceil(sorted.length * (1 - trimShare)) - 1];
    const low = reachOver(place.low + edgeSemitones - lowest);
    const high = reachOver(highest - place.high + edgeSemitones);
    return low > 0 || high > 0 ? { low, high } : undefined;
  };

  return {
    hear: (sung, place) => {
      const last = recent.at(-1);
      if (last && Math.abs(sung.startSeconds - last.seconds) > jumpSeconds) {
        forget();
      }
      for (const frame of listSungFrames(sung)) {
        const step = isOutside(frame.semitone, place)
          ? sung.stepSeconds
          : -sung.stepSeconds;
        outsideSeconds = Math.min(
          mostOutsideSeconds,
          Math.max(0, outsideSeconds + step),
        );
        recent.push(frame);
      }
      const from = (recent.at(-1)?.seconds ?? 0) - keptSeconds;
      recent = recent.filter((frame) => frame.seconds >= from);
      return outsideSeconds >= leastOutsideSeconds &&
        recent.length >= leastVoiced
        ? measure(place)
        : undefined;
    },
  };
};
