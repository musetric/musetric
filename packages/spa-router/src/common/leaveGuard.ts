export type LeaveGuard = (leave: () => void) => boolean;

let guard: LeaveGuard | undefined;

export const guardLeaving = (next: LeaveGuard): (() => void) => {
  guard = next;
  return () => {
    if (guard === next) {
      guard = undefined;
    }
  };
};

export const isHeldByGuard = (leave: () => void): boolean =>
  guard?.(leave) ?? false;
