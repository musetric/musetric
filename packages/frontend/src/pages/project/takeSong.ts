import { type api } from '@musetric/api';
import { useQuery } from '@tanstack/react-query';
import { endpoints } from '../../api/index.js';

export type TakeSong = {
  projectId: number;
  subtitle: readonly api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response | undefined;
};

export const useTakeSong = (projectId: number): TakeSong => {
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data ?? [];
  const lead = useQuery(endpoints.leadLoudness.get(projectId)).data;
  return { projectId, subtitle, lead };
};
