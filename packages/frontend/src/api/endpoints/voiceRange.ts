import { api } from '@musetric/api';
import { requestWithAxios } from '@musetric/api/dom';
import { queryOptions } from '@tanstack/react-query';
import axios from 'axios';

export const get = (projectId: number) =>
  queryOptions({
    queryKey: ['voiceRange', 'get', projectId],
    queryFn: async () => {
      const voiceRange = await requestWithAxios(
        axios,
        api.voiceRange.get.base,
        { params: { projectId } },
      );
      return api.voiceRange.voiceRangeSchema.parse(voiceRange);
    },
    retry: false,
  });
