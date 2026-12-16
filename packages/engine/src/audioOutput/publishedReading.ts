const renderAheadStepSeconds = 0.001;
const clockOffsetStepSeconds = 0.0005;

export type OutputClockReading = {
  renderAhead: number;
  leastAhead?: number;
  clockOffset: number;
  reportedLatency?: number;
  processed?: boolean;
};

const isChanged = (last: OutputClockReading, next: OutputClockReading) =>
  next.processed !== last.processed ||
  Math.abs(next.renderAhead - last.renderAhead) >= renderAheadStepSeconds ||
  Math.abs(next.clockOffset - last.clockOffset) >= clockOffsetStepSeconds ||
  Math.abs((next.reportedLatency ?? 0) - (last.reportedLatency ?? 0)) >=
    renderAheadStepSeconds;

type ReadingListener = (reading: OutputClockReading) => void;

export type PublishedReading = {
  read: () => OutputClockReading | undefined;
  publish: (reading: OutputClockReading) => void;
  clear: () => void;
  subscribe: (listener: ReadingListener) => () => void;
  whenPublished: (limitMs: number) => Promise<void>;
};

export const createPublishedReading = (): PublishedReading => {
  const listeners = new Set<ReadingListener>();
  let published: OutputClockReading | undefined = undefined;

  return {
    read: () => published,
    publish: (reading) => {
      if (published && !isChanged(published, reading)) {
        return;
      }
      published = reading;
      for (const listener of listeners) {
        listener(reading);
      }
    },
    clear: () => {
      published = undefined;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    whenPublished: async (limitMs) => {
      if (published) {
        return;
      }
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined = undefined;
        const finish = () => {
          clearTimeout(timer);
          listeners.delete(finish);
          resolve();
        };
        timer = setTimeout(finish, limitMs);
        listeners.add(finish);
      });
    },
  };
};
