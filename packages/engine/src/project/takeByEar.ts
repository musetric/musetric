import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';
import { type engineProjectChannel } from './protocol.cross.js';
import { type TakePiece } from './takePiece.cross.js';

export type TakeByEar = {
  layTake: (takeId: string, movedFrames: number) => void;
  putTakeBack: () => void;
  readTakePiece: (takeId: string) => Promise<TakePiece | undefined>;
};

type OwnTakeByEar = {
  methods: TakeByEar;
  receive: (message: { readId: number; piece?: TakePiece }) => void;
};

export const createTakeByEar = (
  port: ReturnType<typeof engineProjectChannel.outbound<Worker>>,
): OwnTakeByEar => {
  const reads = new Map<number, ControlledPromise<TakePiece | undefined>>();
  let lastReadId = 0;

  return {
    methods: {
      layTake: (takeId, movedFrames) => {
        port.methods.layTake({ takeId, movedFrames });
      },
      putTakeBack: () => {
        port.methods.putTakeBack();
      },
      readTakePiece: async (takeId) => {
        lastReadId += 1;
        const read = createControlledPromise<TakePiece | undefined>();
        reads.set(lastReadId, read);
        port.methods.readTakePiece({ readId: lastReadId, takeId });
        return read.promise;
      },
    },
    receive: (message) => {
      reads.get(message.readId)?.resolve(message.piece);
      reads.delete(message.readId);
    },
  };
};
