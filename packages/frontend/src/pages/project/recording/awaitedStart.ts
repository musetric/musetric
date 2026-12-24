import {
  type EngineState,
  isSongWaiting,
  isTakeArming,
} from '@musetric/engine';

export type AwaitedStart = 'song' | 'recording';

export const getAwaitedStart = (
  state: Pick<
    EngineState,
    'microphonePreparing' | 'take' | 'transport' | 'motion' | 'range'
  >,
): AwaitedStart | undefined => {
  if (!state.microphonePreparing || !isTakeArming(state)) {
    return undefined;
  }
  return state.range || isSongWaiting(state) ? 'song' : 'recording';
};
