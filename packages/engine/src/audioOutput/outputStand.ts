const timestampWaitMs = 200;

export type OutputStand = {
  read: () => number | undefined;
  allow: () => void;
  forbid: () => void;
  observe: (contextTime: number, heardTime: number) => void;
  passes: (contextTime: number, trusted: boolean, atMs: number) => boolean;
  forget: () => void;
};

export const createOutputStand = (): OutputStand => {
  let standsAt: number | undefined = undefined;
  let movedAtMs: number | undefined = undefined;
  let allowed = false;

  const end = () => {
    standsAt = undefined;
    movedAtMs = undefined;
  };

  return {
    read: () => standsAt,
    allow: () => {
      allowed = true;
    },
    forbid: () => {
      allowed = false;
    },
    observe: (contextTime, heardTime) => {
      if (allowed && standsAt === undefined && heardTime >= contextTime) {
        standsAt = contextTime;
      }
    },
    passes: (contextTime, trusted, atMs) => {
      if (standsAt === undefined) {
        return true;
      }
      if (contextTime === standsAt) {
        return false;
      }
      movedAtMs ??= atMs;
      if (!trusted && atMs - movedAtMs < timestampWaitMs) {
        return false;
      }
      end();
      return true;
    },
    forget: () => {
      allowed = false;
      end();
    },
  };
};
