type HistoryEntry = {
  previous?: string;
  depth?: number;
};

const readEntry = (): HistoryEntry => {
  const { state }: { state: unknown } = window.history;
  return typeof state === 'object' && state ? state : {};
};

const readCurrentUrl = () => {
  const { pathname, hash, search } = window.location;
  return `${pathname}${hash}${search}`;
};

export const readHistoryDepth = (): number => readEntry().depth ?? 0;

export const isPreviousEntry = (url: string): boolean =>
  readEntry().previous === url;

export const pushHistoryEntry = (url: string): void => {
  const entry: HistoryEntry = {
    previous: readCurrentUrl(),
    depth: readHistoryDepth() + 1,
  };
  window.history.pushState(entry, '', url);
};
