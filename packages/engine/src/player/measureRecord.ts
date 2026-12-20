import { type EngineCommandQueue } from './commandQueue.js';
import { type EngineRecorder } from './recorder.js';

export const bindMeasuredTake = async (
  bind: (takeId: string) => Promise<void>,
  takeId: string,
  readStops: () => number,
): Promise<void> => {
  const stops = readStops();
  await bind(takeId);
  if (stops !== readStops())
    throw new Error('The measured take was cancelled before starting');
};

export type MeasureRecord = (
  projectId: number,
  stopVersion: number,
  bind: (takeId: string) => Promise<void>,
) => Promise<() => Promise<boolean>>;

export const createMeasureRecord =
  (
    record: (
      projectId: number,
      bind: (takeId: string) => Promise<void>,
      stopVersion: number,
    ) => Promise<string | undefined>,
    queue: EngineCommandQueue,
    getRecorder: () => EngineRecorder | undefined,
    stop: () => Promise<void>,
  ): MeasureRecord =>
  async (projectId, stopVersion, bind) => {
    const takeId = await record(projectId, bind, stopVersion);
    if (!takeId) throw new Error('The measured take did not start');
    return async () => {
      let stopped = false;
      await queue.run(async () => {
        if (!getRecorder()?.isCurrentTake(takeId)) return;
        stopped = true;
        await stop();
      });
      return stopped;
    };
  };
