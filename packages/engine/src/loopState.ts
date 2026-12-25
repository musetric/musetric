import { type EngineState, isTakeRunning } from './state.js';

export const isTryRunning = (
  state: Pick<EngineState, 'loopTryPhase'>,
): boolean => state.loopTryPhase !== undefined;

export const isLoopFixed = (
  state: Pick<EngineState, 'loopTries' | 'loopTryPhase'>,
): boolean => state.loopTries.length > 0 || isTryRunning(state);

export const isCountingIn = (
  state: Pick<EngineState, 'range' | 'loopTryPhase'>,
  clock: number,
): boolean =>
  state.loopTryPhase !== undefined &&
  state.range !== undefined &&
  clock < state.range.fromFrame;

export const isTryWriting = (
  state: Pick<EngineState, 'range' | 'loopTryPhase'>,
  clock: number,
): boolean => state.loopTryPhase !== undefined && !isCountingIn(state, clock);

export const isTakeWriting = (
  state: Pick<EngineState, 'take' | 'range' | 'loopTryPhase'>,
  clock: number,
): boolean => isTakeRunning(state) && !isCountingIn(state, clock);
