import {
  type SpectrogramLog,
  type WorkerChannel,
  type WorkerMessage,
} from './workerChannel.js';

const answerMs = 10_000;

export type WatchedRequest = {
  url: string;
  sentAt: number;
  endedAt?: number;
  failed: boolean;
};

export type RequestWatch = {
  read: () => WatchedRequest[];
  stop: () => void;
};

export type WorkerWatch = {
  watchFrames: () => Promise<void>;
  takeFrames: () => Promise<SpectrogramLog>;
  watchRequests: () => RequestWatch;
};

export const createWorkerWatch = (channel: WorkerChannel): WorkerWatch => {
  const ask = async <Answer>(
    message: WorkerMessage,
    readAnswer: (answer: WorkerMessage) => Answer | undefined,
  ) => {
    const answered = Promise.withResolvers<Answer>();
    const stopListening = channel.listen((received) => {
      const answer = readAnswer(received);
      if (answer !== undefined) {
        answered.resolve(answer);
      }
    });
    const timer = setTimeout(() => {
      answered.reject(
        new Error(`The spectrogram's worker left ${message.kind} unanswered`),
      );
    }, answerMs);
    channel.post(message);
    return answered.promise.finally(() => {
      clearTimeout(timer);
      stopListening();
    });
  };
  return {
    watchFrames: async () => {
      await ask({ kind: 'watchFrames' }, (answer) =>
        answer.kind === 'framesWatched' ? true : undefined,
      );
    },
    takeFrames: async () =>
      ask({ kind: 'takeFrames' }, (answer) =>
        answer.kind === 'framesTaken' ? answer.log : undefined,
      ),
    watchRequests: () => {
      const requests = new Map<string, WatchedRequest>();
      const stopListening = channel.listen((message) => {
        if (message.kind === 'requestSent') {
          const { id, url, sentAt } = message;
          requests.set(id, { url, sentAt, failed: false });
        }
        if (message.kind === 'requestEnded') {
          const request = requests.get(message.id);
          if (request) {
            request.endedAt = message.endedAt;
            request.failed = message.failed;
          }
        }
      });
      channel.post({ kind: 'watchRequests', watching: true });
      return {
        read: () => [...requests.values()],
        stop: () => {
          channel.post({ kind: 'watchRequests', watching: false });
          stopListening();
        },
      };
    },
  };
};
