import { type SongSpan } from '../places/coverage.es.js';
import { createAskedReads } from './askedReads.js';
import { type engineProjectChannel } from './protocol.cross.js';

export type LeadLevel = {
  readLeadLevel: (
    span: SongSpan,
    stepSeconds: number,
  ) => Promise<Float32Array | undefined>;
};

type OwnLeadLevel = {
  methods: LeadLevel;
  receive: (message: { readId: number; level?: Float32Array }) => void;
};

export const createLeadLevel = (
  port: ReturnType<typeof engineProjectChannel.outbound<Worker>>,
): OwnLeadLevel => {
  const reads = createAskedReads<Float32Array>();

  return {
    methods: {
      readLeadLevel: async (span, stepSeconds) =>
        reads.ask((readId) => {
          port.methods.readLeadLevel({ readId, span, stepSeconds });
        }),
    },
    receive: (message) => {
      reads.answer(message.readId, message.level);
    },
  };
};
