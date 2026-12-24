import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';
import { type engineProjectChannel } from './protocol.cross.js';
import { type TakeChange, type TakeChangeOutcome } from './takeChange.cross.js';

export type ChangeTake = (
  projectId: number,
  takeId: string,
  change: TakeChange,
) => Promise<TakeChangeOutcome>;

type AskedTakeChanges = {
  ask: ChangeTake;
  answer: (message: { changeId: number; outcome: TakeChangeOutcome }) => void;
};

export const createAskedTakeChanges = (
  port: ReturnType<typeof engineProjectChannel.outbound<Worker>>,
): AskedTakeChanges => {
  const asked = new Map<number, ControlledPromise<TakeChangeOutcome>>();
  let lastId = 0;

  return {
    ask: async (projectId, takeId, change) => {
      lastId += 1;
      const changeId = lastId;
      const outcome = createControlledPromise<TakeChangeOutcome>();
      asked.set(changeId, outcome);
      port.methods.changeTake({ changeId, projectId, takeId, change });
      return await outcome.promise;
    },
    answer: (message) => {
      asked.get(message.changeId)?.resolve(message.outcome);
      asked.delete(message.changeId);
    },
  };
};
