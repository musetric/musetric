import { type TopLine } from '@musetric/interaction';
import { useProjectStore } from '../store.js';

const getIndex = () => useProjectStore.getState().openedPlace?.phraseIndex;

export const placeLine: TopLine = {
  getIndex,
  subscribe: (callback) =>
    useProjectStore.subscribe((state) => state.openedPlace, callback),
};
