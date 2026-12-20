import { invoke } from '@tauri-apps/api/core';
import { type FreshTakeClicks, readFreshTake } from '../freshTake.js';

export type FreshSnapshotResult = {
  fresh?: FreshTakeClicks;
  freshUnavailable?: 'budget' | 'ambiguous';
};

export const readFreshSnapshot = async (
  nonce: string,
  sampleRate: number,
  tempo: number,
): Promise<FreshSnapshotResult> => {
  const snapshot = await invoke<ArrayBuffer>('plugin:engine|measure_fresh', {
    nonce,
  }).catch((error: unknown) => {
    if (error === 'MEASURE_FRESH_LIMIT') return 'budget' as const;
    if (error === 'MEASURE_FRESH_AMBIGUOUS') return 'ambiguous' as const;
    throw new Error('The fresh take snapshot could not be read');
  });
  if (snapshot === 'budget' || snapshot === 'ambiguous')
    return { freshUnavailable: snapshot };
  const fresh = readFreshTake(snapshot, sampleRate, tempo);
  return fresh ? { fresh } : { freshUnavailable: 'budget' };
};
