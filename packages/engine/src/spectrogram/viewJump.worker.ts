import { type ViewSpan } from './viewWindow.worker.js';

export const viewJumpWaitMs = 250;
const jumpShare = 0.05;

const isJump = (shown: ViewSpan, next: ViewSpan) =>
  Math.abs(next.from - shown.from) > (next.to - next.from) * jumpShare;

export type ViewJump = {
  holds: (span: ViewSpan, missing: boolean, now: number) => boolean;
  drawn: (span: ViewSpan) => void;
  forget: () => void;
};

export const createViewJump = (): ViewJump => {
  let shown: ViewSpan | undefined = undefined;
  let waitingSince: number | undefined = undefined;

  return {
    holds: (span, missing, now) => {
      if (!missing || !shown || !isJump(shown, span)) {
        waitingSince = undefined;
        return false;
      }
      waitingSince ??= now;
      if (now - waitingSince >= viewJumpWaitMs) {
        waitingSince = undefined;
        return false;
      }
      return true;
    },
    drawn: (span) => {
      shown = span;
      waitingSince = undefined;
    },
    forget: () => {
      shown = undefined;
      waitingSince = undefined;
    },
  };
};
