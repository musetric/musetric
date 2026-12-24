import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';
import { type CalibrationMeasurementListeners } from './measurement.js';
import {
  type RecordingLatencyCalibrationClickPeak,
  type RecordingLatencyCalibrationLevel,
} from './protocol.cross.js';

const floorDb = 8;
const ceilingDb = 32;
const averageLength = 10;
const riseSeconds = 0.05;
const fallSeconds = 0.35;

const toLevel = (message: RecordingLatencyCalibrationLevel) => {
  const { clickIndex, level, quiet } = message;
  if (quiet === undefined || level <= 0 || clickIndex < 0) {
    return 0;
  }
  const levelDb = 20 * Math.log10(level / quiet);
  return Math.min(1, Math.max(0, (levelDb - floorDb) / (ceilingDb - floorDb)));
};

export type CalibrationMeter = CalibrationMeasurementListeners & {
  stop: () => void;
};

export const createCalibrationMeter = (
  store: Store<EngineState>,
): CalibrationMeter => {
  let level = 0;
  const recentLevels: number[] = [];
  const clickLevels: number[][] = [];
  let clickIndex = -1;
  let lastTime: number | undefined = undefined;
  let frame: number | undefined = undefined;

  const flush = (time: number) => {
    frame = undefined;
    const elapsedSeconds =
      lastTime === undefined ? 0 : (time - lastTime) / 1000;
    lastTime = time;
    const average =
      recentLevels.reduce((sum, value) => sum + value, 0) / recentLevels.length;
    const seconds = average > level ? riseSeconds : fallSeconds;
    level += (average - level) * (1 - Math.exp(-elapsedSeconds / seconds));
    store.update((draft) => {
      draft.calibrationLevel = level;
      draft.calibrationClickIndex = clickIndex;
    });
  };

  const judge = (message: RecordingLatencyCalibrationClickPeak) => {
    store.update((draft) => {
      draft.calibrationClicks[message.clickIndex] = message.verdict;
    });
  };

  return {
    onLevel: (message) => {
      const messageLevel = toLevel(message);
      recentLevels.push(messageLevel);
      if (recentLevels.length > averageLength) {
        recentLevels.shift();
      }
      clickIndex = message.clickIndex;
      if (clickIndex >= 0) {
        clickLevels[clickIndex] ??= [];
        clickLevels[clickIndex].push(messageLevel);
      }
      frame ??= requestAnimationFrame(flush);
    },
    onHeard: judge,
    onClosed: judge,
    onDone: (message) => {
      const { verdicts } = message;
      store.update((draft) => {
        draft.calibrationClicks = verdicts;
        draft.calibrationHeard =
          clickLevels[verdicts.lastIndexOf('clear')] ?? [];
      });
    },
    stop: () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
    },
  };
};
