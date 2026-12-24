import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import { queryOptions } from '@tanstack/react-query';
import axios from 'axios';

export const get = (projectId: number) =>
  queryOptions({
    queryKey: ['leadPitch', 'get', projectId],
    queryFn: async () => {
      const leadPitch = await requestWithAxios(axios, api.leadPitch.get.base, {
        params: { projectId },
      });
      return api.leadPitch.leadPitchSchema.parse(leadPitch);
    },
    retry: false,
  });
