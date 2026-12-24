export const volumeFullPercent = 100;
export const volumeMostPercent = 150;
export const volumeTickEvery = 10;

const pushDistance = 12;
const pushesToHint = 2;
const listeningMs = 1000;
const hintMs = 4000;

export type VolumeDrag = (askedPercent: number, pixelsPast: number) => number;

export type VolumeStop = {
  begin: (percent: number, overFull: boolean) => VolumeDrag;
  release: () => void;
  answerTap: () => boolean;
  rest: () => void;
};

export type VolumeStopOptions = {
  onPush: () => void;
  onHint: (call: number | undefined) => void;
};

export const createVolumeStop = (options: VolumeStopOptions): VolumeStop => {
  const { onPush, onHint } = options;
  let pushes = 0;
  let calls = 0;
  let lit = false;
  let awaySince: number | undefined = undefined;
  let fading: ReturnType<typeof setTimeout> | undefined = undefined;

  const light = () => {
    clearTimeout(fading);
    lit = true;
    calls += 1;
    onHint(calls);
  };

  const dark = () => {
    clearTimeout(fading);
    if (!lit) return;
    lit = false;
    onHint(undefined);
  };

  const rest = () => {
    pushes = 0;
    dark();
  };

  const follow = (percent: number) => {
    const now = performance.now();
    if (percent < volumeFullPercent) {
      awaySince ??= now;
    }
    if (awaySince !== undefined && now - awaySince > listeningMs) {
      rest();
    }
    if (percent === volumeFullPercent) {
      awaySince = undefined;
    }
  };

  return {
    begin: (percent, overFull) => {
      clearTimeout(fading);
      if (percent < volumeFullPercent) {
        awaySince ??= -Infinity;
      }
      if (overFull) {
        pushes = 0;
      }
      let stopped = !overFull && percent <= volumeFullPercent;
      let hinted = false;
      let armed = true;
      let turnedAt = 0;
      let last = percent;

      return (askedPercent, pixelsPast) => {
        const asked = Math.min(Math.max(askedPercent, 0), volumeMostPercent);
        if (!stopped) {
          if (overFull || asked > volumeFullPercent) {
            if (asked > volumeFullPercent) dark();
            return asked;
          }
          stopped = true;
        }
        const next = Math.min(asked, volumeFullPercent);
        const stood = last === volumeFullPercent;
        last = next;
        follow(next);
        const past = Math.max(pixelsPast, 0);
        if (!armed) {
          turnedAt = Math.max(turnedAt, past);
          if (turnedAt - past >= pushDistance) {
            armed = true;
            turnedAt = past;
          }
          return next;
        }
        turnedAt = Math.min(turnedAt, past);
        if (past - turnedAt < pushDistance) {
          return next;
        }
        armed = false;
        turnedAt = past;
        pushes += 1;
        if (stood) {
          onPush();
        }
        if (pushes >= pushesToHint && !hinted) {
          hinted = true;
          pushes = 0;
          light();
        }
        return next;
      };
    },
    release: () => {
      if (!lit) return;
      clearTimeout(fading);
      fading = setTimeout(dark, hintMs);
    },
    answerTap: () => {
      if (!lit) return false;
      light();
      return true;
    },
    rest,
  };
};

const keyDirections: Partial<Record<string, number>> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
};

export type VolumeKey = { key: string; shiftKey: boolean; repeat: boolean };

export const pressVolumeKey = (
  percent: number,
  event: VolumeKey,
): number | undefined => {
  if (event.key === 'Home') {
    return 0;
  }
  if (event.key === 'End') {
    return percent < volumeFullPercent ? volumeFullPercent : volumeMostPercent;
  }
  const direction = keyDirections[event.key];
  if (direction === undefined) {
    return undefined;
  }
  const next = percent + direction * (event.shiftKey ? 1 : volumeTickEvery);
  const passes = (percent - volumeFullPercent) * (next - volumeFullPercent) < 0;
  const held = event.repeat && percent === volumeFullPercent && direction > 0;
  if (passes || held) {
    return volumeFullPercent;
  }
  return Math.min(Math.max(next, 0), volumeMostPercent);
};
