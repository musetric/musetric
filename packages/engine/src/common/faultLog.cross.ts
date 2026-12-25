import axios from 'axios';
import { createKeptLog, type KeptLog } from './keptLog.cross.js';

const textLimit = 800;
const levels = ['info', 'warn', 'error'] as const;

const toJson = (value: unknown): string => {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

const toText = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  if (value instanceof Error) {
    return `${value.name}: ${value.message} ${value.stack ?? ''}`;
  }
  return toJson(value);
};

const followConsole = (log: KeptLog) => {
  for (const level of levels) {
    const say = console[level].bind(console);
    console[level] = (...said: unknown[]) => {
      log.write(said.map(toText).join(' ').slice(0, textLimit), level);
      say(...said);
    };
  }
};

const readCause = (event: Event): unknown => {
  if (event instanceof ErrorEvent) {
    return event.error ?? event.message;
  }
  return event instanceof PromiseRejectionEvent ? event.reason : event.type;
};

const followErrors = (log: KeptLog, scope: EventTarget) => {
  for (const type of ['error', 'unhandledrejection']) {
    scope.addEventListener(type, (event) => {
      const cause = toText(readCause(event));
      log.write(`not caught: ${cause}`.slice(0, textLimit), 'error');
    });
  }
};

const followRequests = (log: KeptLog) => {
  axios.interceptors.response.use(undefined, (error: unknown) => {
    if (axios.isAxiosError(error) && !axios.isCancel(error)) {
      const { config, response, code } = error;
      const [path] = (config?.url ?? '').split('?');
      const answer = response ? `status ${response.status}` : (code ?? 'none');
      log.write(`request ${config?.method} ${path} failed: ${answer}`, 'warn');
    }
    throw error;
  });
};

export const startFaultLog = (source: string, scope: EventTarget): KeptLog => {
  const log = createKeptLog(source);
  followConsole(log);
  followErrors(log, scope);
  followRequests(log);
  return log;
};
