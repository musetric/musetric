import { getGlideLeft } from '../pitchAxis/axis.cross.js';
import { type SpectrogramTake } from './protocol.cross.js';

const glideMs = 600;

type TransposedTake = Pick<SpectrogramTake, 'key' | 'transpose' | 'octave'>;

export const toTranspose = (
  take: Pick<TransposedTake, 'transpose' | 'octave'>,
): number => take.transpose + 12 * take.octave;

type ShownTranspose = {
  transpose: number;
  from: number;
};

export type ShownTransposes = {
  set: (takes: readonly TransposedTake[], epochMs: number) => void;
  glide: (epochMs: number) => void;
  isGliding: () => boolean;
  read: (key: string) => number;
  readShown: (key: string) => number;
  readStamp: () => number;
};

export const createShownTransposes = (): ShownTransposes => {
  let transposes = new Map<string, ShownTranspose>();
  let startedAt = 0;
  let left = 0;
  let stamp = 0;

  const readShown = (key: string): number => {
    const take = transposes.get(key);
    return take ? take.transpose + (take.from - take.transpose) * left : 0;
  };

  return {
    set: (takes, epochMs) => {
      const changed = takes.some((take) => {
        const known = transposes.get(take.key);
        return known !== undefined && known.transpose !== toTranspose(take);
      });
      const readFrom = (take: TransposedTake): number => {
        const known = transposes.get(take.key);
        if (!known) {
          return toTranspose(take);
        }
        return changed ? readShown(take.key) : known.from;
      };
      transposes = new Map(
        takes.map((take) => [
          take.key,
          { transpose: toTranspose(take), from: readFrom(take) },
        ]),
      );
      if (changed) {
        startedAt = epochMs;
        left = 1;
        stamp += 1;
      }
    },
    glide: (epochMs) => {
      if (left > 0) {
        left = getGlideLeft({ startedAt, durationMs: glideMs }, epochMs);
        stamp += 1;
      }
    },
    isGliding: () => left > 0,
    read: (key) => transposes.get(key)?.transpose ?? 0,
    readShown,
    readStamp: () => stamp,
  };
};
