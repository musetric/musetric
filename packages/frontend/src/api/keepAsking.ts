import { type QueryKey } from '@tanstack/react-query';
import axios from 'axios';
import { queryClient } from './queryClient.js';

const longestPauseMs = 10_000;

export const isMissing = (error: unknown): boolean =>
  axios.isAxiosError(error) &&
  error.response?.status === axios.HttpStatusCode.NotFound;

export const keepAsking = (queryKey: QueryKey) => ({
  retry: (_failures: number, error: unknown) =>
    queryClient.getQueryData(queryKey) !== undefined && !isMissing(error),
  retryDelay: (failures: number) =>
    Math.min(1000 * 2 ** failures, longestPauseMs),
});
