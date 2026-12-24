import { create } from 'zustand';
import { readHistoryDepth } from './historyEntry.js';

type ShownAddress = Pick<Location, 'pathname' | 'search' | 'hash'>;

type ShownLocation = {
  depth: number;
  address?: ShownAddress;
};

export const useShownLocation = create<ShownLocation>(() => ({ depth: 0 }));

export const showLocation = (): void => {
  const { pathname, search, hash } = window.location;
  useShownLocation.setState({
    depth: readHistoryDepth(),
    address: { pathname, search, hash },
  });
};

export const readShownAddress = (): ShownAddress =>
  useShownLocation.getState().address ?? window.location;
