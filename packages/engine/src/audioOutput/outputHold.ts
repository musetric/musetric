import { median, pushWithin, trimmed } from './clockReadings.cross.js';

const agreementSeconds = 0.002;
const agreementWindow = 30;
const newOutputSeconds = 0.05;
const newOutputMs = 3000;
const steadySeconds = 0.005;

export type HeldReading = {
  renderAhead: number;
  heardShift: number;
};

export type HeardDelay = {
  renderAhead: number;
  reported: boolean;
  atMs: number;
};

export type OutputHold = {
  keep: (reading: HeldReading) => void;
  keeps: () => boolean;
  resume: () => void;
  read: () => HeldReading | undefined;
  hear: (heard: HeardDelay) => boolean;
  release: () => void;
  forget: () => void;
};

export const createOutputHold = (): OutputHold => {
  let kept: HeldReading | undefined = undefined;
  let held: HeldReading | undefined = undefined;
  const delays: number[] = [];
  const reported: HeardDelay[] = [];

  const release = () => {
    held = undefined;
    delays.length = 0;
    reported.length = 0;
  };

  const followReported = (heard: HeardDelay) => {
    if (!heard.reported) {
      reported.length = 0;
      return;
    }
    if (reported.at(-1)?.atMs === heard.atMs) {
      return;
    }
    reported.push(heard);
    while (
      reported.length > 1 &&
      heard.atMs - reported[1].atMs >= newOutputMs
    ) {
      reported.shift();
    }
  };

  const agrees = (target: HeldReading) =>
    delays.length === agreementWindow &&
    Math.abs(median(delays) - target.renderAhead) < agreementSeconds;

  const isNewOutput = (target: HeldReading) => {
    const first = reported.at(0);
    const last = reported.at(-1);
    if (!first || !last || last.atMs - first.atMs < newOutputMs) {
      return false;
    }
    const values = reported.map((entry) => entry.renderAhead);
    const middle = median(values);
    return (
      Math.abs(middle - target.renderAhead) > newOutputSeconds &&
      trimmed(values).every((value) => Math.abs(value - middle) < steadySeconds)
    );
  };

  return {
    keep: (reading) => {
      kept = reading;
    },
    keeps: () => kept !== undefined,
    resume: () => {
      release();
      held = kept;
      kept = undefined;
    },
    read: () => held,
    hear: (heard) => {
      if (!held) {
        return false;
      }
      pushWithin(delays, heard.renderAhead, agreementWindow);
      followReported(heard);
      return agrees(held) || isNewOutput(held);
    },
    release,
    forget: () => {
      kept = undefined;
      release();
    },
  };
};
