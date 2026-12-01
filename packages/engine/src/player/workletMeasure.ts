import { type EngineMeasured } from '../protocol.cross.js';

export type EngineWorkletMeasured = Omit<EngineMeasured, 'outputGainDb'>;

export type WorkletMeasure = {
  request: (
    failed: boolean,
    send: () => void,
  ) => Promise<EngineWorkletMeasured>;
  receive: (measured: EngineWorkletMeasured) => void;
  fail: () => void;
};

export const createWorkletMeasure = (): WorkletMeasure => {
  let latest: EngineWorkletMeasured | undefined = undefined;
  const waiters: PromiseWithResolvers<EngineWorkletMeasured>[] = [];
  const readLatest = async () =>
    latest ?? Promise.reject(new Error('The audio thread failed unmeasured'));

  return {
    request: async (failed, send) => {
      if (failed) {
        return readLatest();
      }
      const waiter = Promise.withResolvers<EngineWorkletMeasured>();
      waiters.push(waiter);
      send();
      return waiter.promise;
    },
    receive: (measured) => {
      latest = measured;
      for (const waiter of waiters.splice(0)) {
        waiter.resolve(measured);
      }
    },
    fail: () => {
      for (const waiter of waiters.splice(0)) {
        if (latest) {
          waiter.resolve(latest);
        } else {
          waiter.reject(new Error('The audio thread failed unmeasured'));
        }
      }
    },
  };
};
