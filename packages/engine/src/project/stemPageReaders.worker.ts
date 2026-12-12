import { type MasterPageParts, type StemType } from '@musetric/audio/es';
import {
  type StemPageSamples,
  stemPagesChannel,
  type StemPagesInfo,
} from './stemPages.cross.js';
import stemPagesWorkerUrl from './stemPages.worker.ts?worker&url';

export type StemPageReader = {
  open: (
    projectId: number,
    sampleRate: number,
    signal: AbortSignal,
  ) => Promise<StemPagesInfo>;
  close: () => void;
  read: (
    index: number,
    parts: MasterPageParts,
    signal: AbortSignal,
  ) => Promise<StemPageSamples>;
  setWanted: (indices: number[]) => void;
};

type Pending<Value> = {
  resolve: (value: Value) => void;
  reject: (error: Error) => void;
};

const createStemPageReader = (
  stem: StemType,
  keepAwake: boolean,
): StemPageReader => {
  const port = stemPagesChannel.outbound(
    new Worker(stemPagesWorkerUrl, { type: 'module' }),
  );
  const openings = new Map<number, Pending<StemPagesInfo>>();
  const reads = new Map<number, Pending<StemPageSamples>>();
  let nextId = 0;

  const request = async <Value>(
    pending: Map<number, Pending<Value>>,
    signal: AbortSignal,
    send: (id: number) => void,
  ) => {
    signal.throwIfAborted();
    return new Promise<Value>((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, { resolve, reject });
      send(id);
      signal.addEventListener(
        'abort',
        () => {
          if (pending.delete(id)) {
            port.methods.cancel({ id });
            reject(signal.reason);
          }
        },
        { once: true },
      );
    });
  };

  port.bindHandlers({
    opened: (message) => {
      openings.get(message.id)?.resolve(message);
      openings.delete(message.id);
    },
    page: (message) => {
      reads.get(message.id)?.resolve(message);
      reads.delete(message.id);
    },
    failed: (message) => {
      const error = new Error(message.reason);
      openings.get(message.id)?.reject(error);
      openings.delete(message.id);
      reads.get(message.id)?.reject(error);
      reads.delete(message.id);
    },
  });

  return {
    open: async (projectId, sampleRate, signal) =>
      request(openings, signal, (id) => {
        port.methods.open({ id, projectId, stem, sampleRate, keepAwake });
      }),
    close: () => {
      port.methods.close();
    },
    read: async (index, parts, signal) =>
      request(reads, signal, (id) => {
        port.methods.read({ id, index, parts });
      }),
    setWanted: (indices) => {
      port.methods.setWanted({ indices });
    },
  };
};

export type StemPageReaders = Record<StemType, StemPageReader>;

export const createStemPageReaders = (keepAwake: boolean): StemPageReaders => ({
  lead: createStemPageReader('lead', keepAwake),
  backing: createStemPageReader('backing', keepAwake),
  instrumental: createStemPageReader('instrumental', keepAwake),
});
