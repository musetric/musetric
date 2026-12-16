import { type ViewSpan } from './viewWindow.worker.js';

export const viewJumpWaitMs = 250;
export const viewJumpShare = 0.1;

const isApart = (last: ViewSpan, next: ViewSpan) =>
  next.to <= last.from || next.from >= last.to;

export type ViewJump = {
  holds: (span: ViewSpan, missingShare: number, now: number) => boolean;
  drawn: () => void;
  forget: () => void;
};

export const createViewJump = (): ViewJump => {
  let shown = false;
  let last: ViewSpan | undefined = undefined;
  let waitingSince: number | undefined = undefined;

  return {
    holds: (span, missingShare, now) => {
      const jumped = last !== undefined && isApart(last, span);
      last = span;
      if (!shown || missingShare < viewJumpShare) {
        waitingSince = undefined;
        return false;
      }
      if (jumped) {
        waitingSince ??= now;
      }
      if (waitingSince === undefined) {
        return false;
      }
      if (now - waitingSince >= viewJumpWaitMs) {
        waitingSince = undefined;
        return false;
      }
      return true;
    },
    drawn: () => {
      shown = true;
      waitingSince = undefined;
    },
    forget: () => {
      shown = false;
      last = undefined;
      waitingSince = undefined;
    },
  };
};
