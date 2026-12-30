export type RouteDevice = 'output' | 'microphone';

export type HearingRun = 'take' | 'try' | 'timing' | 'volume' | 'clicks';

export type RouteRun = 'song' | HearingRun;

export type SungPart = 'kept' | 'dropped';

export type RouteStop = {
  device: RouteDevice;
  run: RouteRun;
  sung?: SungPart;
  past?: boolean;
};

export type StoppedState = {
  routeStop?: RouteStop;
};

export const hasJustStopped = (state: StoppedState): boolean =>
  state.routeStop !== undefined && !state.routeStop.past;

export const isRecordedRun = (run: RouteRun): boolean =>
  run === 'take' || run === 'try';

export const isCalibrationRun = (run: RouteRun): boolean =>
  run === 'timing' || run === 'volume' || run === 'clicks';

export type RouteChange = {
  device: RouteDevice;
  became: 'gone' | 'takenOver';
};

export const isStoppedBy = (run: RouteRun, change: RouteChange): boolean =>
  run !== 'song' || (change.device === 'output' && change.became === 'gone');
