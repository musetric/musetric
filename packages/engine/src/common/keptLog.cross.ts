import { api } from '@musetric/api';

const flushMs = 1_000;
const retryMs = 5_000;
const waitingLimit = 1_000;
const minuteMs = 60_000;
const minuteLimit = 150;

export type KeptLog = {
  write: (text: string, level?: api.log.Level) => void;
  flush: () => Promise<void>;
  leave: (beacon: (path: string, body: Blob) => boolean) => void;
};

export const createKeptLog = (source: string): KeptLog => {
  const { path } = api.log.write.base;
  let waiting: api.log.Line[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  let minuteStart = 0;
  let minuteCounts = { said: 0, faults: 0 };

  const toBody = (lines: api.log.Line[]) => {
    const request: api.log.write.Request = { source, lines };
    return new Blob([JSON.stringify(request)], { type: 'application/json' });
  };

  const runLater = (run: () => Promise<void>, delayMs: number) => {
    timer ??= setTimeout(run, delayMs);
  };

  const send = async () => {
    clearTimeout(timer);
    timer = undefined;
    if (waiting.length === 0) {
      return;
    }
    const lines = waiting;
    waiting = [];
    try {
      await fetch(path, { method: 'POST', body: toBody(lines) });
    } catch {
      waiting = [...lines, ...waiting].slice(-waitingLimit);
      runLater(send, retryMs);
    }
  };

  const push = (at: number, level: api.log.Level, text: string) => {
    waiting.push({ at, level, text });
    runLater(send, flushMs);
  };

  return {
    write: (text, level = 'info') => {
      const at = Date.now();
      if (at - minuteStart >= minuteMs) {
        const missed =
          Math.max(minuteCounts.said - minuteLimit, 0) +
          Math.max(minuteCounts.faults - minuteLimit, 0);
        minuteStart = at;
        minuteCounts = { said: 0, faults: 0 };
        if (missed > 0) {
          push(at, 'warn', `${missed} lines of a minute were left out`);
        }
      }
      const kind = level === 'info' ? 'said' : 'faults';
      minuteCounts[kind] += 1;
      if (minuteCounts[kind] <= minuteLimit) {
        push(at, level, text);
      }
    },
    flush: send,
    leave: (beacon) => {
      if (waiting.length > 0 && beacon(path, toBody(waiting))) {
        waiting = [];
      }
    },
  };
};
