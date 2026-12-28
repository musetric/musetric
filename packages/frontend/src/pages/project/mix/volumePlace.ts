import { fullMarkPlace, fullWidth, overLeft, overWidth } from './barParts.js';
import { volumeFullPercent, volumeMostPercent } from './volumeStop.js';

export const overPercent = volumeMostPercent - volumeFullPercent;

export const placeOf = (percent: number): number => {
  if (percent === volumeFullPercent) {
    return fullMarkPlace;
  }
  return percent < volumeFullPercent
    ? (percent / volumeFullPercent) * fullWidth
    : overLeft + ((percent - volumeFullPercent) / overPercent) * overWidth;
};

export const percentAt = (place: number): number => {
  if (place >= fullWidth && place <= overLeft) {
    return volumeFullPercent;
  }
  return Math.round(
    place < fullWidth
      ? (Math.max(place, 0) / fullWidth) * volumeFullPercent
      : volumeFullPercent +
          (Math.min(place - overLeft, overWidth) / overWidth) * overPercent,
  );
};
