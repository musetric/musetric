export type RouteDevice = 'output' | 'microphone';

export type HearingRun = 'take' | 'try' | 'timing' | 'volume' | 'clicks';

export type RouteRun = 'song' | HearingRun;

export type RouteStop = {
  device: RouteDevice;
  run: RouteRun;
  kept: boolean;
};

export const isCalibrationRun = (run: RouteRun): boolean =>
  run === 'timing' || run === 'volume' || run === 'clicks';

export type RouteChange = {
  device: RouteDevice;
  became: 'gone' | 'takenOver';
};

export const isStoppedBy = (run: RouteRun, change: RouteChange): boolean =>
  run !== 'song' || (change.device === 'output' && change.became === 'gone');
