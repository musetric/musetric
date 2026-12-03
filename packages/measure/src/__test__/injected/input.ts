import { type MeasureInput } from '../measureInput.js';

export type InputBridge = {
  send: (input: MeasureInput) => Promise<void>;
  finish: (id: number) => void;
  abandon: () => void;
};

export const createInputBridge = (
  post: (id: number, input: MeasureInput) => void,
): InputBridge => {
  const waiting = new Map<number, PromiseWithResolvers<void>>();
  let lastId = 0;
  return {
    send: async (input) => {
      lastId += 1;
      const done = Promise.withResolvers<void>();
      waiting.set(lastId, done);
      post(lastId, input);
      await done.promise;
    },
    finish: (id) => {
      waiting.get(id)?.resolve();
      waiting.delete(id);
    },
    abandon: () => {
      for (const done of waiting.values()) {
        done.reject(new Error('The command left without playing the input'));
      }
      waiting.clear();
    },
  };
};
