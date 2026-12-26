export const waitSeconds = async (seconds: number, signal: AbortSignal) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, seconds * 1000);
  const end = () => {
    resolve();
  };
  signal.addEventListener('abort', end);
  if (signal.aborted) {
    end();
  }
  await promise;
  clearTimeout(timer);
  signal.removeEventListener('abort', end);
};
