import {
  isWithinSpread,
  median,
  pushWithin,
  trimmedMean,
} from './clockReadings.es.js';
import { createClockStall } from './clockStall.cross.js';
import {
  type Heard,
  heardReaders,
  type OutputClockBasis,
  reportedLatencyReaders,
} from './outputClockBasis.js';
import { createOutputHold } from './outputHold.js';
import { createOutputRender } from './outputRender.js';
import { createOutputRest, resumeLimitMs } from './outputRest.js';
import { readClockOffset, readReportedOffsets } from './outputTimestamp.js';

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

export type OutputClockReading = {
  renderAhead: number;
  clockOffset: number;
  reportedLatency?: number;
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
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let published: OutputClockReading | undefined = undefined;
  let reportedLatency: number | undefined = undefined;
  let refilling = false;
  let standing = false;
  let offsetHeardMs = 0;
  let offsetSettled = false;
  let reported: boolean | undefined = undefined;
  const hold = createOutputHold();
  let runningSinceMs =
    context.state === 'running' ? performance.now() : undefined;
  let pausedOnOutput = false;
  let resumedOnKept = false;
  let active = true;
  let timer: ReturnType<typeof setInterval> | undefined = undefined;
  let timerMs = 0;
  const stall = createClockStall(
    stallMs,
    context.currentTime,
    performance.now(),
  );
  const render = createOutputRender(context.currentTime);

  const followRender = (nowMs: number) => {
    const state = render.observe(context.currentTime, nowMs);
    if (state === 'starts') {
      contextOffsets.length = 0;
    }
    return state !== 'stands';
  };

  const clearSamples = () => {
    renderAheads.length = 0;
    clockOffsets.length = 0;
  };

  const releaseHeld = () => {
    hold.release();
    refilling = false;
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
    pausedOnOutput = false;
    resumedOnKept = false;
    hold.forget();
    releaseHeld();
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
    const held = hold.read();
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
    if (!followRender(nowMs)) {
      return;
    }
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
    if (
      hold.hear({
        renderAhead,
        reported: heard.reported,
        atMs: heard.performanceMs,
      })
    ) {
      releaseHeld();
    }
    const delay = pushRenderAhead(
      renderAhead,
      pushClockOffset(heard) && !refilling,
    );
    if (delay === undefined) {
      return;
    }
    const held = hold.read();
    publish({
      renderAhead: delay,
      clockOffset: held
        ? trimmedMean(contextOffsets) - held.renderAhead
        : median(clockOffsets),
      reportedLatency,
    });
  };

  const readBurst = () => {
    clockOffsets.length = 0;
    contextOffsets.length = 0;
    for (const delay of startupSampleDelaysMs) {
      setTimeout(sample, delay);
    }
  };

  const outputRest = createOutputRest(
    () => context,
    async () => {
      if (!byTimestamp || hold.read()) {
        return;
      }
      const offsets = await readReportedOffsets(
        () => context,
        startupSampleDelaysMs,
      );
      if (
        published &&
        offsets.length >= refillCount &&
        Math.abs(median(offsets) - published.clockOffset) > timestampMoveSeconds
      ) {
        forgetOutput();
        readBurst();
      }
    },
  );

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
      const nowMs = performance.now();
      stall.observe(context.currentTime, nowMs);
      followRender(nowMs);
    }
  };

  const readIntervalMs = () => {
    if (isResting()) {
      return restObserveMs;
    }
    return standing || render.stands() || (refilling && !hold.read())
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
    if (byTimestamp && !running && !hold.keeps() && published) {
      hold.keep({ renderAhead: published.renderAhead });
    }
    resumedOnKept = running && pausedOnOutput;
    pausedOnOutput = !running && (pausedOnOutput || published !== undefined);
    if (resumedOnKept) {
      releaseHeld();
      hold.resume();
    }
    contextOffsets.length = 0;
    render.restart(context.currentTime);
    if (!running) {
      render.release();
    }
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
      const settlingMs = resumedOnKept ? 0 : readSettlingMs();
      if (settlingMs > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, settlingMs);
        });
      }
      if (context.state === 'running') {
        await render.whenRenders(resumeLimitMs);
      }
      sample();
    },
    wake: async () => {
      if (await outputRest.resume()) {
        stall.restart(performance.now());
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
          readBurst();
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
