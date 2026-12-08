import { createClockStall } from './clockStall.cross.js';
import {
  isWithinSpread,
  median,
  pushWithin,
  trimmedMean,
} from './clockWindow.cross.js';
import {
  type Heard,
  heardReaders,
  type OutputClockBasis,
  reportedLatencyReaders,
} from './outputClockBasis.js';
import { createOutputRest } from './outputRest.js';

const sampleIntervalMs = 100;
const refillIntervalMs = 20;
const refillCount = 6;
const restObserveMs = 500;
const sampleWindow = 15;
const contextOffsetWindow = 30;
const startupSampleSpacingMs = 3;
const startupSampleDelaysMs = Array.from(
  { length: sampleWindow },
  (_, index) => index * startupSampleSpacingMs,
);
const timestampMoveSeconds = 0.005;
const renderAheadStepSeconds = 0.001;
const clockOffsetStepSeconds = 0.0005;
const settleMs = 1000;
const stallMs = 500;
const heldAgreementSeconds = 0.002;
const heldAgreementWindow = 30;

const heldOutputSeconds = 0.05;
const trimmedShare = 0.2;

const isSteadyAround = (values: readonly number[], middle: number) => {
  const sorted = values.toSorted((left, right) => left - right);
  const cut = Math.floor(sorted.length * trimmedShare);
  return sorted
    .slice(cut, sorted.length - cut)
    .every((value) => Math.abs(value - middle) < timestampMoveSeconds);
};

const readClockOffset = (heard: Heard) =>
  heard.contextTime - (performance.timeOrigin + heard.performanceMs) / 1000;

export type OutputClockReading = {
  renderAhead: number;
  clockOffset: number;
  reportedLatency?: number;
};

type HeldReading = {
  renderAhead: number;
  heardShift: number;
};

export type EngineOutputClock = {
  read: () => OutputClockReading | undefined;
  subscribe: (listener: (reading: OutputClockReading) => void) => () => void;
  whenSettled: () => Promise<void>;
  wake: () => Promise<void>;
  setActive: (active: boolean) => void;
  keepRunning: () => () => void;
  rests: () => boolean;
  changeOutput: () => void;
  attach: (context: AudioContext) => void;
};

export const createEngineOutputClock = (
  initialContext: AudioContext,
  basis: OutputClockBasis,
): EngineOutputClock => {
  const readHeard = heardReaders[basis];
  const readReportedLatency = reportedLatencyReaders[basis];
  const byTimestamp = basis === 'timestamp';
  let context = initialContext;
  const renderAheads: number[] = [];
  const clockOffsets: number[] = [];
  const contextOffsets: number[] = [];
  const reportedWhileHeld: number[] = [];
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let published: OutputClockReading | undefined = undefined;
  let reportedLatency: number | undefined = undefined;
  let refilling = false;
  let standing = false;
  let offsetHeardMs = 0;
  let offsetSettled = false;
  let reported: boolean | undefined = undefined;
  let pausedReading: HeldReading | undefined = undefined;
  let held: HeldReading | undefined = undefined;
  let runningSinceMs =
    context.state === 'running' ? performance.now() : undefined;
  let active = true;
  const outputRest = createOutputRest(() => context);
  let timer: ReturnType<typeof setInterval> | undefined = undefined;
  let timerMs = 0;
  const stall = createClockStall(
    stallMs,
    context.currentTime,
    performance.now(),
  );

  const clearSamples = () => {
    renderAheads.length = 0;
    clockOffsets.length = 0;
  };

  const releaseHeld = () => {
    held = undefined;
    refilling = false;
    reportedWhileHeld.length = 0;
    clearSamples();
  };

  const readOffsetSettled = (heard: Heard, clockOffset: number) =>
    heard.reported
      ? clockOffsets.length > 0 &&
        Math.abs(clockOffset - median(clockOffsets)) <= timestampMoveSeconds
      : byTimestamp ||
        clockOffsets.length < refillCount ||
        isWithinSpread(clockOffsets, clockOffset, timestampMoveSeconds);

  const forgetOutput = () => {
    pausedReading = undefined;
    releaseHeld();
  };

  const isHeldOver = (kept: HeldReading) => {
    if (reportedWhileHeld.length < heldAgreementWindow) {
      return false;
    }
    const middle = median(reportedWhileHeld);
    const away = Math.abs(middle - kept.renderAhead);
    return (
      away < heldAgreementSeconds ||
      (away > heldOutputSeconds && isSteadyAround(reportedWhileHeld, middle))
    );
  };

  const pushClockOffset = (heard: Heard) => {
    if (clockOffsets.length > 0 && heard.performanceMs === offsetHeardMs) {
      return offsetSettled;
    }
    const clockOffset = readClockOffset(heard);
    offsetSettled = readOffsetSettled(heard, clockOffset);
    if (!offsetSettled && clockOffsets.length > 0) {
      clockOffsets.length = 0;
      refilling = true;
    }
    pushWithin(clockOffsets, clockOffset, sampleWindow);
    offsetHeardMs = heard.performanceMs;
    if (clockOffsets.length >= refillCount) {
      refilling = false;
    }
    return offsetSettled;
  };

  const pushRenderAhead = (renderAhead: number, settled: boolean) => {
    if (settled || held || !published) {
      pushWithin(
        renderAheads,
        held ? held.renderAhead : renderAhead,
        sampleWindow,
      );
    }
    return renderAheads.length > 0
      ? Math.max(0, median(renderAheads))
      : published?.renderAhead;
  };

  const publish = (reading: OutputClockReading) => {
    const changed =
      published === undefined ||
      Math.abs(reading.renderAhead - published.renderAhead) >=
        renderAheadStepSeconds ||
      Math.abs(reading.clockOffset - published.clockOffset) >=
        clockOffsetStepSeconds ||
      Math.abs((reportedLatency ?? 0) - (published.reportedLatency ?? 0)) >=
        renderAheadStepSeconds;
    if (!changed) {
      return;
    }
    published = reading;
    for (const listener of listeners) {
      listener(reading);
    }
  };

  const sample = () => {
    if (context.state !== 'running') {
      return;
    }
    const nowMs = performance.now();
    stall.observe(context.currentTime, nowMs);
    pushWithin(
      contextOffsets,
      context.currentTime - (performance.timeOrigin + nowMs) / 1000,
      contextOffsetWindow,
    );
    const heard = readHeard(context, nowMs);
    reportedLatency = readReportedLatency(context) ?? reportedLatency;
    standing = heard.standing;
    if (heard.reported !== reported) {
      refilling = reported !== undefined;
      reported = heard.reported;
      clearSamples();
    }
    const renderAhead =
      context.currentTime -
      (heard.contextTime + (nowMs - heard.performanceMs) / 1000);
    if (held) {
      pushWithin(reportedWhileHeld, renderAhead, heldAgreementWindow);
      if (isHeldOver(held)) {
        releaseHeld();
      }
    }
    const delay = pushRenderAhead(
      renderAhead,
      pushClockOffset(heard) && !refilling,
    );
    if (delay === undefined) {
      return;
    }
    publish({
      renderAhead: delay,
      clockOffset: held
        ? trimmedMean(contextOffsets) + held.heardShift
        : median(clockOffsets),
      reportedLatency,
    });
  };

  const readSettlingMs = () =>
    runningSinceMs === undefined
      ? settleMs
      : Math.max(0, settleMs - (performance.now() - runningSinceMs));

  const isResting = () =>
    !active &&
    renderAheads.length >= sampleWindow &&
    (context.state !== 'running' || readSettlingMs() === 0);

  const observeStall = () => {
    if (context.state === 'running') {
      stall.observe(context.currentTime, performance.now());
    }
  };

  const readIntervalMs = () => {
    if (isResting()) {
      return restObserveMs;
    }
    return standing || (refilling && !held)
      ? refillIntervalMs
      : sampleIntervalMs;
  };

  const schedule = () => {
    const ms = readIntervalMs();
    if (timer !== undefined && timerMs === ms) {
      return;
    }
    clearInterval(timer);
    timerMs = ms;
    timer = setInterval(() => {
      if (isResting()) {
        observeStall();
      } else {
        sample();
      }
      schedule();
    }, ms);
  };

  const applyState = () => {
    const running = context.state === 'running';
    if (
      byTimestamp &&
      !running &&
      !pausedReading &&
      published &&
      contextOffsets.length > 0
    ) {
      pausedReading = {
        renderAhead: published.renderAhead,
        heardShift: published.clockOffset - trimmedMean(contextOffsets),
      };
    }
    if (running && pausedReading) {
      releaseHeld();
      held = pausedReading;
      pausedReading = undefined;
    }
    contextOffsets.length = 0;
    runningSinceMs = running ? performance.now() : undefined;
    stall.restart(performance.now());
    for (const delay of startupSampleDelaysMs) {
      setTimeout(sample, delay);
    }
  };

  const listen = (target: AudioContext) => {
    target.addEventListener('statechange', () => {
      if (target === context) {
        applyState();
      }
    });
    target.addEventListener('sinkchange', () => {
      if (target === context) {
        forgetOutput();
      }
    });
  };

  schedule();
  listen(context);

  return {
    read: () => published,
    whenSettled: async () => {
      const settlingMs = readSettlingMs();
      if (settlingMs > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, settlingMs);
        });
      }
      sample();
    },
    wake: async () => {
      if (await outputRest.resume()) {
        return;
      }
      const nowMs = performance.now();
      stall.observe(context.currentTime, nowMs);
      if (!stall.isStalled(nowMs)) {
        return;
      }
      await context.suspend();
      await context.resume();
    },
    setActive: (next) => {
      if (active === next) {
        return;
      }
      const rested = isResting();
      active = next;
      if (active) {
        if (rested) {
          clockOffsets.length = 0;
          contextOffsets.length = 0;
          for (const delay of startupSampleDelaysMs) {
            setTimeout(sample, delay);
          }
        }
        sample();
      }
      schedule();
      outputRest.setNeeded(active);
    },
    keepRunning: outputRest.keepRunning,
    rests: outputRest.rests,
    changeOutput: forgetOutput,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    attach: (next) => {
      context = next;
      published = undefined;
      forgetOutput();
      listen(next);
      applyState();
      outputRest.attach(next);
    },
  };
};
