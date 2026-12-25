import { type QueryFunctionContext } from '@tanstack/react-query';
import axios from 'axios';

const longestPauseMs = 10_000;

const pauseMs = (attempt: number): number =>
  Math.min(1000 * 2 ** attempt, longestPauseMs);

const isMissing = (error: unknown): boolean =>
  axios.isAxiosError(error) &&
  error.response?.status === axios.HttpStatusCode.NotFound;

const waitUnlessAborted = async (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer);
      resolve();
    });
  });

export const keepAsking = <Answer>(
  ask: (context: QueryFunctionContext) => Promise<Answer>,
) => {
  const askFrom = async (
    context: QueryFunctionContext,
    attempt: number,
  ): Promise<Answer> => {
    try {
      return await ask(context);
    } catch (error) {
      const { client, queryKey, signal } = context;
      const isFirst = client.getQueryData(queryKey) === undefined;
      if (isFirst || isMissing(error) || signal.aborted) {
        throw error;
      }
      await waitUnlessAborted(pauseMs(attempt), signal);
      signal.throwIfAborted();
      return askFrom(context, attempt + 1);
    }
  };
  return async (context: QueryFunctionContext) => askFrom(context, 0);
};
