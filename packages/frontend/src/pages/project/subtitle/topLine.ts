import { type TopLine } from '@musetric/interaction';

export const noTopLine: TopLine = {
  getIndex: () => undefined,
  subscribe: () => () => undefined,
};
