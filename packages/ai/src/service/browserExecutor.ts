import { readGpuSupport } from './browserGpuSupport.js';
import { type BrowserJobApis } from './browserJob.js';
import { createUnitServer } from './browserUnitServing.js';
import {
  type ExecutorLogLevel,
  type ExecutorMessage,
  type HostCommand,
  type JobCommand,
  readHostCommand,
} from './jobProtocol.js';

export const executorLockName = 'musetric-executor';

const deviceLossDelayMs = 1000;

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const describeLogged = (value: unknown): string => {
  const text = String(value);
  if (!(value instanceof Error) || value.stack === undefined) {
    return text;
  }
  return value.stack.startsWith(text) ? value.stack : `${text}\n${value.stack}`;
};

const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]', '::1'];

const readSocketUrl = (jobUrl: string): string | undefined => {
  const url = new URL(jobUrl);
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    return undefined;
  }
  return loopbackHosts.includes(url.hostname) ? url.toString() : undefined;
};

const pause = async (delayMs: number, signal: AbortSignal): Promise<void> => {
  const paused = Promise.withResolvers<void>();
  const timer = setTimeout(paused.resolve, delayMs);
  const cancel = (): void => {
    clearTimeout(timer);
    paused.resolve();
  };
  signal.addEventListener('abort', cancel, { once: true });
  await paused.promise;
  signal.removeEventListener('abort', cancel);
};

const settlesWithin = async (
  promise: Promise<unknown>,
  delayMs: number,
  signal: AbortSignal,
): Promise<boolean> =>
  Promise.race([
    promise.then(() => true),
    pause(delayMs, signal).then(() => false),
  ]);

type RunningJob = {
  job: Promise<void> | undefined;
  spent: boolean;
};

type LogSink = {
  send: ((message: ExecutorMessage) => void) | undefined;
};

type ConnectionOptions = {
  socketUrl: string;
  apis: BrowserJobApis;
  deviceLost: Promise<string>;
  signal: AbortSignal;
  logs: LogSink;
  reload: () => void;
  ready?: Promise<void>;
};

const serveConnection = async (
  connection: ConnectionOptions,
): Promise<boolean> => {
  const { socketUrl, apis, deviceLost, signal, logs, ready } = connection;
  const socket = new WebSocket(socketUrl);
  const send = (message: ExecutorMessage): void => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };
  const unitServer = createUnitServer({
    unitOpened: (jobId, attemptId) => {
      send({ type: 'unitOpened', jobId, attemptId });
    },
    unitDone: (jobId, attemptId, unit) => {
      send({ type: 'unitDone', jobId, attemptId, unit });
    },
  });
  const running: RunningJob = { job: undefined, spent: false };
  const close = (): void => {
    socket.close();
  };

  const giveUpDevice = (reason: string): void => {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    send({
      type: 'log',
      level: 'error',
      message: `The GPU device was lost: ${reason}`,
    });
    send({ type: 'deviceLost' });
    running.spent = true;
    close();
  };

  const runJob = async (command: JobCommand): Promise<void> => {
    try {
      const api = apis[command.api];
      if (!api) {
        throw new Error(`Browser API ${command.api} is not initialized`);
      }
      await ready;
      const result = await api(command.request, {
        reportLoading: (progress) => {
          send({ type: 'loading', jobId: command.jobId, ...progress });
        },
        reportBuilding: () => {
          send({ type: 'building', jobId: command.jobId });
        },
        reportLoaded: () => {
          send({ type: 'loaded', jobId: command.jobId });
        },
        reportRunning: (progress) => {
          send({
            type: 'running',
            jobId: command.jobId,
            pass: 'decode',
            ...progress,
          });
        },
        serveUnits: async (serving) =>
          await unitServer.serve(command.jobId, serving),
      });
      send({ type: 'result', jobId: command.jobId, result });
    } catch (error) {
      const lost = await settlesWithin(deviceLost, deviceLossDelayMs, signal);
      if (lost || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      send({
        type: 'log',
        level: 'error',
        message: `The ${command.api} job failed: ${describeLogged(error)}`,
      });
      send({
        type: 'failed',
        jobId: command.jobId,
        error: describeError(error),
      });
      running.spent = true;
      close();
    }
  };

  const acceptJob = (command: JobCommand): void => {
    if (running.job !== undefined) {
      send({
        type: 'failed',
        jobId: command.jobId,
        error: 'The executor is already running a job',
      });
      return;
    }
    running.job = runJob(command).finally(() => {
      running.job = undefined;
    });
  };

  const abandon = async (): Promise<void> => {
    await unitServer.abandon('the executor lost its connection to the host');
    await running.job;
  };

  const closed = Promise.withResolvers<void>();
  signal.addEventListener('abort', close, { once: true });
  socket.addEventListener('close', () => {
    closed.resolve();
  });
  socket.addEventListener('error', () => {
    closed.resolve();
  });
  socket.addEventListener('open', () => {
    logs.send = send;
    void deviceLost.then(giveUpDevice);
    void readGpuSupport().then((support) => {
      send({ type: 'ready', ...support });
    });
  });
  const obey = (command: HostCommand): void => {
    if (command.type === 'ping') {
      send({ type: 'pong' });
      return;
    }
    if (command.type === 'reload') {
      connection.reload();
      return;
    }
    if (command.type === 'job') {
      acceptJob(command);
      return;
    }
    unitServer.dispatch(command);
  };
  const read = (text: string): HostCommand | undefined => {
    try {
      return readHostCommand(text);
    } catch (error) {
      send({
        type: 'log',
        level: 'error',
        message: `The executor cannot read a host message: ${describeLogged(error)}`,
      });
      close();
      return undefined;
    }
  };
  socket.addEventListener('message', (event: MessageEvent<string>) => {
    const command = read(event.data);
    if (command) {
      obey(command);
    }
  });

  await closed.promise;
  logs.send = undefined;
  signal.removeEventListener('abort', close);
  close();
  await Promise.race([abandon(), deviceLost]);
  return running.spent;
};

export type JobExecutorOptions = {
  jobUrl: string;
  apis: BrowserJobApis;
  deviceLost: Promise<string>;
  reconnectDelayMs: number;
  restart: () => void;
  ready?: Promise<void>;
};

export type JobExecutor = {
  stop: () => Promise<void>;
  log: (level: ExecutorLogLevel, message: string) => void;
};

export const startJobExecutor = (options: JobExecutorOptions): JobExecutor => {
  const socketUrl = readSocketUrl(options.jobUrl);
  if (socketUrl === undefined) {
    throw new Error('The job executor accepts a local socket url only');
  }
  const controller = new AbortController();
  const { signal } = controller;
  const logs: LogSink = { send: undefined };
  const stopped = navigator.locks
    .request(executorLockName, { signal }, async () => {
      while (!signal.aborted) {
        const spent = await serveConnection({
          socketUrl,
          apis: options.apis,
          deviceLost: options.deviceLost,
          signal,
          logs,
          reload: options.restart,
          ready: options.ready,
        });
        if (spent) {
          return true;
        }
        await pause(options.reconnectDelayMs, signal);
      }
      return false;
    })
    .then((spent) => {
      if (spent) {
        options.restart();
      }
    })
    .catch((error: unknown) => {
      if (!signal.aborted) {
        throw error;
      }
    });
  return {
    stop: async () => {
      controller.abort();
      await stopped;
    },
    log: (level, message) => {
      logs.send?.({ type: 'log', level, message });
    },
  };
};
