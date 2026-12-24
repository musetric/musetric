import { type EngineState, isRecording, isSongWaiting } from '@musetric/engine';

export type AwaitedStart = 'song' | 'recording';

export const getAwaitedStart = (
  state: Pick<
    EngineState,
    'microphonePreparing' | 'transport' | 'motion' | 'range'
  >,
): AwaitedStart | undefined => {
  if (!state.microphonePreparing || !isRecording(state)) {
    return undefined;
  }
  return state.range || isSongWaiting(state) ? 'song' : 'recording';
};
