import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';

export type AskedReads<Value> = {
  ask: (send: (readId: number) => void) => Promise<Value | undefined>;
  answer: (readId: number, value: Value | undefined) => void;
};

export const createAskedReads = <Value>(): AskedReads<Value> => {
  const reads = new Map<number, ControlledPromise<Value | undefined>>();
  let lastReadId = 0;

  return {
    ask: async (send) => {
      lastReadId += 1;
      const read = createControlledPromise<Value | undefined>();
      reads.set(lastReadId, read);
      send(lastReadId);
      return read.promise;
    },
    answer: (readId, value) => {
      reads.get(readId)?.resolve(value);
      reads.delete(readId);
    },
  };
};
