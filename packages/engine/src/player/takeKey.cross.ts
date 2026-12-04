const blobPrefix = 'blob:';
const heldPrefix = 'held:';

export const blobTakeKey = (blobId: string): string => `${blobPrefix}${blobId}`;

export const heldTakeKey = (takeId: string, run: number): string =>
  `${heldPrefix}${String(run)}:${takeId}`;

export type TakeKey = { blobId: string } | { takeId: string; run: number };

export const readTakeKey = (key: string): TakeKey => {
  if (key.startsWith(blobPrefix)) {
    return { blobId: key.slice(blobPrefix.length) };
  }
  if (key.startsWith(heldPrefix)) {
    const [run, ...takeId] = key.slice(heldPrefix.length).split(':');
    return { takeId: takeId.join(':'), run: Number(run) };
  }
  throw new Error(`${key} is no key of a take`);
};
