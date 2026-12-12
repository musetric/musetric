import { type PlayerPort, type PlayerPortChannel } from '../protocol.cross.js';

const messageMs = 1;
const microtaskTurns = 30;

const noop = (): void => undefined;

export const flushMicrotasks = async (): Promise<void> => {
  for (let turn = 0; turn < microtaskTurns; turn += 1) {
    await Promise.resolve();
  }
};

export type ThreadName = 'page' | 'audio' | 'worker';

type StagePort = PlayerPort & { receive: (data: unknown) => void };

type Task = { atMs: number; run: () => void };

export type Threads = {
  now: () => number;
  pass: (ms: number) => void;
  delayAnswers: (ms: number) => void;
  post: (from: ThreadName, to: ThreadName, run: () => void) => void;
  link: (first: ThreadName, second: ThreadName) => PlayerPortChannel;
  deliver: (thread: ThreadName) => Promise<void>;
};

export const createThreads = (): Threads => {
  const tasks: Record<ThreadName, Task[]> = { page: [], audio: [], worker: [] };
  let nowMs = 0;
  let answerMs = messageMs;

  const post: Threads['post'] = (from, to, run) => {
    const delayMs = from === 'audio' ? answerMs : messageMs;
    tasks[to].push({ atMs: nowMs + delayMs, run });
  };

  const createEnd = (
    own: ThreadName,
    other: ThreadName,
    readOther: () => StagePort | undefined,
  ): StagePort => {
    const received: unknown[] = [];
    let handler: PlayerPort['onmessage'] | undefined = undefined;
    const read = () => {
      if (handler && received.length > 0) {
        handler(new MessageEvent('message', { data: received.shift() }));
      }
    };
    return {
      get onmessage() {
        // eslint-disable-next-line musetric/no-null-literal -- a port starts with no handler, as the DOM's MessagePort does
        return handler ?? null;
      },
      set onmessage(next) {
        handler = next;
        const reads = received.map(() => ({ atMs: nowMs, run: read }));
        tasks[own].push(...reads);
      },
      postMessage: (data) => {
        post(own, other, () => readOther()?.receive(data));
      },
      receive: (data) => {
        received.push(data);
        read();
      },
      close: noop,
    };
  };

  return {
    now: () => nowMs,
    pass: (ms) => {
      nowMs += ms;
    },
    delayAnswers: (ms) => {
      answerMs = ms;
    },
    post,
    link: (first, second) => {
      let port2: StagePort | undefined = undefined;
      const port1 = createEnd(first, second, () => port2);
      port2 = createEnd(second, first, () => port1);
      return { port1, port2 };
    },
    deliver: async (thread) => {
      const due = tasks[thread].filter((task) => task.atMs <= nowMs);
      tasks[thread] = tasks[thread].filter((task) => task.atMs > nowMs);
      for (const task of due) {
        task.run();
        await flushMicrotasks();
      }
    },
  };
};
