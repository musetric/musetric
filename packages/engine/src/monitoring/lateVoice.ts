import { type EngineState, getOutputLatencyFrameCount } from '../state.js';

export const mostVoiceDelayMs = 30;

export const getLateVoiceMs = (
  state: Pick<
    EngineState,
    | 'outputLatencyFrameCount'
    | 'outputLatencyFloorFrameCount'
    | 'reportedOutputLatencyFrameCount'
    | 'outputCorrectionFrameCount'
  >,
  sampleRate: number,
): number | undefined => {
  if (state.outputCorrectionFrameCount === undefined) {
    return undefined;
  }
  const heardMs = Math.floor(
    (getOutputLatencyFrameCount(state) / sampleRate) * 1000,
  );
  return heardMs > mostVoiceDelayMs ? heardMs : undefined;
};
