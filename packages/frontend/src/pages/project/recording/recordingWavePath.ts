import { generateWaveformSegments } from '@musetric/audio/waveform';

export const recordingWaveColumns = 240;

export const recordingWavePath = (
  peaks: Float32Array,
  height: number,
): string => {
  const segments = generateWaveformSegments(peaks, recordingWaveColumns);
  if (segments.length === 0) return '';

  const points = segments.length === 1 ? [segments[0], segments[0]] : segments;
  const middle = height / 2;
  const x = (index: number) =>
    ((index * (recordingWaveColumns - 1)) / (points.length - 1)).toFixed(2);
  const top = points
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${x(index)} ${(middle * (1 - point.max)).toFixed(2)}`,
    )
    .join('');
  const bottom = points
    .map(
      (point, index) => `L${x(index)} ${(middle * (1 - point.min)).toFixed(2)}`,
    )
    .reverse()
    .join('');
  return `${top}${bottom}Z`;
};
