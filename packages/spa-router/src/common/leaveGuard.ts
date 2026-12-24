import { createStore } from 'zustand/vanilla';

export type LeaveGuard = (leave: () => void) => boolean;

type LeaveGuardState = {
  guard?: LeaveGuard;
};

const leaveGuardStore = createStore<LeaveGuardState>(() => ({}));

export const guardLeaving = (guard: LeaveGuard): (() => void) => {
  leaveGuardStore.setState({ guard });
  return () => {
    if (leaveGuardStore.getState().guard === guard) {
      leaveGuardStore.setState({ guard: undefined });
    }
  };
};

export const isHeldByGuard = (leave: () => void): boolean =>
  leaveGuardStore.getState().guard?.(leave) ?? false;
