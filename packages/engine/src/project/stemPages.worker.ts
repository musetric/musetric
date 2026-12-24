import { type MasterPages, openMasterPages } from '@musetric/audio/decoder';
import { getMasterAudioRange } from '../audioRequest/audioRequest.worker.js';
import {
  type AwakeThread,
  createAwakeThread,
} from '../common/awakeThread.cross.js';
import { stemPagesChannel, type StemPagesOpen } from './stemPages.cross.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

type QueuedRead = {
  index: number;
  run: () => Promise<void>;
};

const serveStemPages = (): void => {
  const port = stemPagesChannel.inbound(self);
  let awakeThread: AwakeThread | undefined = undefined;
  let opened: MasterPages | undefined = undefined;
  const requests = new Map<number, AbortController>();
  const queue: QueuedRead[] = [];
  let wanted: number[] = [];
  let reading: Promise<void> = Promise.resolve();

  const rank = (read: QueuedRead) => {
    const at = wanted.indexOf(read.index);
    return at === -1 ? wanted.length : at;
  };

  const takeNext = () => {
    let next = 0;
    for (let at = 1; at < queue.length; at += 1) {
      if (rank(queue[at]) < rank(queue[next])) {
        next = at;
      }
    }
    return queue.splice(next, 1).at(0);
  };

  const openMaster = async (message: StemPagesOpen) => {
    const { id, projectId, stem, blobId, sampleRate } = message;
    const controller = new AbortController();
    requests.set(id, controller);
    try {
      opened?.free();
      opened = undefined;
      const pages = await openMasterPages(
        async (from, to, signal) =>
          getMasterAudioRange({
            projectId,
            type: stem,
            blobId,
            from,
            to,
            signal,
          }),
        controller.signal,
      );
      if (pages.sampleRate !== sampleRate) {
        pages.free();
        throw new Error(
          `The ${stem} master is at ${String(pages.sampleRate)} Hz, the player at ${String(sampleRate)} Hz`,
        );
      }
      opened = pages;
      port.methods.opened({
        id,
        frameCount: pages.frameCount,
        channelCount: pages.channelCount,
        pageStarts: pages.pageStarts,
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        port.methods.failed({ id, reason: describe(error) });
      }
    } finally {
      requests.delete(id);
    }
  };

  port.bindHandlers({
    open: (message) => {
      awakeThread ??= createAwakeThread(message.keepAwake);
      awakeThread.setActive(true);
      void openMaster(message);
    },
    close: () => {
      awakeThread?.setActive(false);
      opened?.free();
      opened = undefined;
    },
    read: (message) => {
      const { id, index, parts } = message;
      const pages = opened;
      if (!pages) {
        port.methods.failed({ id, reason: 'No master is open' });
        return;
      }
      const controller = new AbortController();
      requests.set(id, controller);
      const run = async () => {
        try {
          if (controller.signal.aborted) {
            return;
          }
          const page = await pages.read(index, parts, controller.signal);
          port.methods.page({
            id,
            index,
            startFrame: page.startFrame,
            frameCount: page.frameCount,
            ...(page.samples ? { samples: page.samples } : {}),
            ...(page.mean ? { mean: page.mean } : {}),
          });
        } catch (error) {
          if (!controller.signal.aborted) {
            port.methods.failed({ id, reason: describe(error) });
          }
        } finally {
          requests.delete(id);
        }
      };
      queue.push({ index, run });
      reading = reading.then(async () => takeNext()?.run());
    },
    setWanted: (message) => {
      wanted = message.indices;
    },
    cancel: (message) => {
      requests.get(message.id)?.abort();
    },
  });
};

serveStemPages();
