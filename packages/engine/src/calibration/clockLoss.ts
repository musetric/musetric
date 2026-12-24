const sampleIntervalMs = 10;
const edgeSampleCount = 20;
const toleratedLossMs = 4;

export type ClockLoss = {
  isLost: () => boolean;
  stop: () => void;
};

export const watchClockLoss = (readContextTime: () => number): ClockLoss => {
  const leadsMs: number[] = [];
  const sample = () => {
    leadsMs.push(readContextTime() * 1000 - performance.now());
  };
  sample();
  const timer = setInterval(sample, sampleIntervalMs);

  return {
    isLost: () => {
      sample();
      const first = Math.max(...leadsMs.slice(0, edgeSampleCount));
      const last = Math.max(...leadsMs.slice(-edgeSampleCount));
      return first - last > toleratedLossMs;
    },
    stop: () => {
      clearInterval(timer);
    },
  };
};
