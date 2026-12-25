import { createAskedReads } from './askedReads.js';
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
  const reads = createAskedReads<TakePiece>();

  return {
    methods: {
      layTake: (takeId, movedFrames) => {
        port.methods.layTake({ takeId, movedFrames });
      },
      putTakeBack: () => {
        port.methods.putTakeBack();
      },
      readTakePiece: async (takeId) =>
        reads.ask((readId) => {
          port.methods.readTakePiece({ readId, takeId });
        }),
    },
    receive: (message) => {
      reads.answer(message.readId, message.piece);
    },
  };
};
