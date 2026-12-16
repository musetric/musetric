export const viewJumpWaitMs = 250;
export const viewJumpShare = 0.1;

export type ViewJump = {
  holds: (missingShare: number, now: number) => boolean;
  drawn: () => void;
  forget: () => void;
};

export const createViewJump = (): ViewJump => {
  let shown = false;
  let waitingSince: number | undefined = undefined;

  return {
    holds: (missingShare, now) => {
      if (!shown || missingShare < viewJumpShare) {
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
    drawn: () => {
      shown = true;
      waitingSince = undefined;
    },
    forget: () => {
      shown = false;
      waitingSince = undefined;
    },
  };
};
