import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import { type StemType } from '@musetric/audio/es';
import { queryOptions } from '@tanstack/react-query';
import axios from 'axios';

export const masterWave = (projectId: number, type: StemType) =>
  queryOptions({
    queryKey: ['audio', 'masterWave', projectId, type],
    queryFn: async (context) =>
      requestWithAxios(axios, api.audio.masterWave.base, {
        params: { projectId, type },
        signal: context.signal,
      }),
    staleTime: Infinity,
  });
