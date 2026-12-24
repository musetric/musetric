export const minimumRecordingLatencyMs = 0;
export const maximumRecordingLatencyMs = 1000;

export const clampRecordingLatencyFrameCount = (
  frameCount: number,
  sampleRate: number,
) =>
  Math.max(
    Math.round((minimumRecordingLatencyMs / 1000) * sampleRate),
    Math.min(
      Math.round((maximumRecordingLatencyMs / 1000) * sampleRate),
      frameCount,
    ),
  );

const sameRecordingLatencyMs = 30;

export const isSameRecordingLatency = (
  one: number,
  other: number,
  sampleRate: number,
): boolean =>
  Math.abs(one - other) <= (sameRecordingLatencyMs / 1000) * sampleRate;
