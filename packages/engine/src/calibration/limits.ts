export const recordingLatencyCalibrationClickCount = 5;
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
