import { invoke } from '@tauri-apps/api/core';

const bindDeadlineMs = 1500;
const cancelDeadlineMs = 5000;

const withDeadline = async (
  operation: Promise<unknown>,
  duration: number,
  failure: string,
): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(failure));
    }, duration);
  });
  try {
    await Promise.race([
      operation.catch(() => {
        throw new Error(failure);
      }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export const bindFreshTake = async (
  nonce: string,
  takeId: string,
): Promise<void> =>
  withDeadline(
    invoke('plugin:engine|measure_bind', { nonce, takeId }),
    bindDeadlineMs,
    'The fresh take binding failed or timed out',
  );

export const cancelFreshTake = async (nonce: string): Promise<void> =>
  withDeadline(
    invoke('plugin:engine|measure_cancel', { nonce }),
    cancelDeadlineMs,
    'The fresh recording cleanup is pending',
  );
