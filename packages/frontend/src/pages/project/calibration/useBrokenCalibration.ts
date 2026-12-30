import { type HearingRun } from '@musetric/engine';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type Calibration } from './calibrationOrder.js';

const runsOf: Record<Calibration, readonly HearingRun[]> = {
  timing: ['timing', 'clicks'],
  voice: ['volume'],
};

export const useBrokenCalibration = (calibration: Calibration): boolean =>
  useEngineStore((state) =>
    runsOf[calibration].some((run) => run === state.routeStop?.run),
  );
