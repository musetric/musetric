import { type Engine, isPlaying, isRecording } from '@musetric/engine';

export const whileIdle = async <Value>(
  engine: Engine,
  run: () => Promise<Value>,
  release?: (value: Value) => void,
  cancelled?: () => boolean,
): Promise<Value> => {
  const busy = () =>
    engine.store.get().transport.busy ||
    isPlaying(engine.store.get()) ||
    isRecording(engine.store.get());
  if (busy() || cancelled?.())
    throw new Error('The fresh take measurement requires an idle player');
  const transition = { changed: false };
  const unsubscribe = engine.store.subscribe(
    (state) => state.transport,
    () => {
      transition.changed = true;
    },
  );
  try {
    const result = await run();
    if (transition.changed || busy() || cancelled?.()) {
      release?.(result);
      throw new Error('The player changed during fresh take preparation');
    }
    return result;
  } finally {
    unsubscribe();
  }
};
