import { isWithinSpread, median, pushWithin } from './clockReadings.es.js';
import { createClockStall } from './clockStall.cross.js';
import {
  type Heard,
  heardReaders,
  type OutputClockBasis,
  reportedLatencyReaders,
} from './outputClockBasis.js';
import { createOutputContextOffset } from './outputContextOffset.js';
import { createOutputDoubt } from './outputDoubt.js';
import { createOutputHold } from './outputHold.js';
import { createOutputRender } from './outputRender.js';
import { createOutputRest, resumeLimitMs } from './outputRest.js';
import { readClockOffset, readReportedOffsets } from './outputTimestamp.js';
import {
  createPublishedReading,
  type OutputClockReading,
} from './publishedReading.js';

const sampleIntervalMs = 100;
const refillIntervalMs = 20;
const refillCount = 6;
const restObserveMs = 500;
const sampleWindow = 15;
const startupSampleSpacingMs = 3;
const startupSampleDelaysMs = Array.from(
  { length: sampleWindow },
  (_, index) => index * startupSampleSpacingMs,
);
const timestampMoveSeconds = 0.005;
const settleMs = 1000;
const stallMs = 500;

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
  const contextOffset = createOutputContextOffset();
  const published = createPublishedReading();
  let reportedLatency: number | undefined = undefined;
  let refilling = false;
  let standing = false;
  let offsetHeardMs = 0;
  let offsetSettled = false;
  let reported: boolean | undefined = undefined;
  const hold = createOutputHold();
  const doubt = createOutputDoubt();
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
      contextOffset.clear();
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
    doubt.forget();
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
    if (settled || held || !published.read()) {
      pushWithin(
        renderAheads,
        held ? held.renderAhead : renderAhead,
        sampleWindow,
      );
    }
    return renderAheads.length > 0
      ? Math.max(0, median(renderAheads))
      : published.read()?.renderAhead;
  };

  const hearDoubt = (renderAhead: number, heard: Heard, atMs: number) => {
    if (hold.read()) {
      return false;
    }
    const last = published.read();
    const answer = doubt.hear(
      { renderAhead, atMs },
      heard.reported === reported ? last?.renderAhead : undefined,
    );
    if (answer === 'trusted') {
      return false;
    }
    clearSamples();
    if (answer === 'stood') {
      published.clear();
      return false;
    }
    if (last) {
      published.publish({
        renderAhead: last.renderAhead,
        clockOffset: contextOffset.read() - last.renderAhead,
        reportedLatency,
      });
    }
    return true;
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
    contextOffset.push(
      context.currentTime,
      (performance.timeOrigin + nowMs) / 1000,
    );
    const heard = readHeard(context, nowMs);
    reportedLatency = readReportedLatency(context) ?? reportedLatency;
    standing = heard.standing;
    const renderAhead =
      context.currentTime -
      (heard.contextTime + (nowMs - heard.performanceMs) / 1000);
    if (hearDoubt(renderAhead, heard, nowMs)) {
      return;
    }
    if (heard.reported !== reported) {
      refilling = reported !== undefined;
      reported = heard.reported;
      clearSamples();
    }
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
    published.publish({
      renderAhead: delay,
      clockOffset: held
        ? contextOffset.read() - held.renderAhead
        : median(clockOffsets),
      reportedLatency,
    });
  };

  const readBurst = () => {
    clockOffsets.length = 0;
    contextOffset.clear();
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
      const last = published.read();
      if (
        last &&
        offsets.length >= refillCount &&
        Math.abs(median(offsets) - last.clockOffset) > timestampMoveSeconds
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
    const last = published.read();
    if (byTimestamp && !running && !hold.keeps() && last) {
      hold.keep({ renderAhead: last.renderAhead });
    }
    resumedOnKept = running && pausedOnOutput;
    pausedOnOutput = !running && (pausedOnOutput || last !== undefined);
    if (resumedOnKept) {
      releaseHeld();
      hold.resume();
    }
    contextOffset.clear();
    doubt.forget();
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
    read: published.read,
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
    subscribe: published.subscribe,
    attach: (next) => {
      context = next;
      published.clear();
      forgetOutput();
      listen(next);
      applyState();
      outputRest.attach(next);
    },
  };
};
