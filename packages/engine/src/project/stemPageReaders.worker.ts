import { type MasterPageParts, type StemType } from '@musetric/audio/es';
import {
  type StemPageSamples,
  stemPagesChannel,
  type StemPagesInfo,
} from './stemPages.cross.js';
import stemPagesWorkerUrl from './stemPages.worker.ts?worker&url';

export type StemPageReader = {
  open: (projectId: number, sampleRate: number) => Promise<StemPagesInfo>;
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

type Opening = Pending<StemPagesInfo> & { id: number };

const createStemPageReader = (stem: StemType): StemPageReader => {
  const port = stemPagesChannel.outbound(
    new Worker(stemPagesWorkerUrl, { type: 'module' }),
  );
  let opening: Opening | undefined = undefined;
  const reads = new Map<number, Pending<StemPageSamples>>();
  let nextId = 0;

  port.bindHandlers({
    opened: (message) => {
      if (opening?.id === message.id) {
        opening.resolve(message);
        opening = undefined;
      }
    },
    page: (message) => {
      reads.get(message.id)?.resolve(message);
      reads.delete(message.id);
    },
    failed: (message) => {
      const error = new Error(message.reason);
      if (opening?.id === message.id) {
        opening.reject(error);
        opening = undefined;
        return;
      }
      reads.get(message.id)?.reject(error);
      reads.delete(message.id);
    },
  });

  return {
    open: async (projectId, sampleRate) =>
      new Promise<StemPagesInfo>((resolve, reject) => {
        opening?.reject(new Error(`The ${stem} master was opened again`));
        const id = nextId;
        nextId += 1;
        opening = { id, resolve, reject };
        port.methods.open({ id, projectId, stem, sampleRate });
      }),
    read: async (index, parts, signal) => {
      signal.throwIfAborted();
      return new Promise<StemPageSamples>((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        reads.set(id, { resolve, reject });
        port.methods.read({ id, index, parts });
        signal.addEventListener(
          'abort',
          () => {
            if (reads.delete(id)) {
              port.methods.cancel({ id });
              reject(signal.reason);
            }
          },
          { once: true },
        );
      });
    },
    setWanted: (indices) => {
      port.methods.setWanted({ indices });
    },
  };
};

export type StemPageReaders = Record<StemType, StemPageReader>;

export const createStemPageReaders = (): StemPageReaders => ({
  lead: createStemPageReader('lead'),
  backing: createStemPageReader('backing'),
  instrumental: createStemPageReader('instrumental'),
});
