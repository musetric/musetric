import { type EngineState, getOutputLatencyFrameCount } from '../state.js';

export const mostVoiceDelayMs = 60;
export const noticedVoiceDelayMs = 30;

type LateVoiceState = Pick<
  EngineState,
  | 'latencyDevicePairKey'
  | 'outputLatencyFrameCount'
  | 'outputLatencyFloorFrameCount'
  | 'reportedOutputLatencyFrameCount'
  | 'outputCorrectionFrameCount'
>;

type LowestDelay = {
  devicePairKey: string | undefined;
  correctionFrameCount: number;
  frameCount: number;
};

export const createLateVoiceReader = (sampleRate: number) => {
  let lowest: LowestDelay | undefined = undefined;

  const follow = (state: LateVoiceState): LowestDelay | undefined => {
    const devicePairKey = state.latencyDevicePairKey;
    const correctionFrameCount = state.outputCorrectionFrameCount;
    if (
      correctionFrameCount === undefined ||
      state.outputLatencyFrameCount === 0
    ) {
      return undefined;
    }
    const frameCount = getOutputLatencyFrameCount(state);
    const holds =
      lowest?.devicePairKey === devicePairKey &&
      lowest?.correctionFrameCount === correctionFrameCount &&
      lowest.frameCount <= frameCount;
    return holds ? lowest : { devicePairKey, correctionFrameCount, frameCount };
  };

  return (state: LateVoiceState): number | undefined => {
    lowest = follow(state);
    if (!lowest) {
      return undefined;
    }
    const heardMs = Math.floor((lowest.frameCount / sampleRate) * 1000);
    return heardMs > mostVoiceDelayMs ? heardMs : undefined;
  };
};
