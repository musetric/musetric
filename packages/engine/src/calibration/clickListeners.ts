import { type Store } from '../common/store.js';
import { type EngineState, getOutputLatencyFrameCount } from '../state.js';
import { type CalibrationMeasurementListeners } from './measurement.js';

const getMiddle = (frameCounts: number[]): number =>
  frameCounts.toSorted((one, other) => one - other)[
    Math.floor(frameCounts.length / 2)
  ];

const getMicrophoneShare = (
  state: EngineState,
  latencyFrameCounts: number[],
): number =>
  state.timedRoundTripFrameCount === undefined
    ? getMiddle(latencyFrameCounts) - getOutputLatencyFrameCount(state)
    : state.timedRoundTripFrameCount - state.outputLatencyFrameCount;

export const createClickListeners = (
  store: Store<EngineState>,
): CalibrationMeasurementListeners => {
  const latencies = new Map<number, number>();

  return {
    onLevel: (message) => {
      const { clickIndex } = message;
      if (clickIndex > store.get().calibrationClickIndex) {
        store.update((draft) => {
          draft.calibrationClickIndex = clickIndex;
        });
      }
    },
    onPeak: (message, latencyFrameCount) => {
      const { clickIndex, peak, verdict } = message;
      if (verdict !== 'missed') {
        latencies.set(clickIndex, latencyFrameCount);
      }
      store.update((draft) => {
        draft.calibrationClicks[clickIndex] = verdict;
        draft.calibrationTones[clickIndex] = peak.tone;
        if (latencies.size > 0) {
          const share = getMicrophoneShare(draft, [...latencies.values()]);
          draft.calibrationHeard = draft.calibrationClicks.map((_, index) => {
            const latency = latencies.get(index);
            return latency && Math.max(0, latency - share);
          });
        }
      });
    },
    onDone: (message) => {
      store.update((draft) => {
        draft.calibrationClicks = message.verdicts;
      });
    },
  };
};
