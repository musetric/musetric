import { toEpochMs } from '../common/epochTime.cross.js';
import { median, pushWithin } from './clockReadings.es.js';
import { createClockStall } from './clockStall.cross.js';
import { createFirstReading } from './firstReading.js';
import {
  createHeardOffsets,
  isToldElsewhere,
  sampleWindow,
  startupSampleDelaysMs,
} from './heardOffsets.js';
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
import { createOutputRest, type OutputStay } from './outputRest.js';
import { createOutputStand } from './outputStand.js';
import {
  createPublishedReading,
  type OutputClockReading,
} from './publishedReading.js';

const sampleIntervalMs = 100;
const refillIntervalMs = 20;
const restObserveMs = 500;
const settleMs = 1000;
const stallMs = 500;

export type EngineOutputClock = OutputStay & {
  read: () => OutputClockReading | undefined;
  subscribe: (listener: (reading: OutputClockReading) => void) => () => void;
  whenSettled: () => Promise<void>;
  whenRead: () => Promise<void>;
  wake: () => Promise<void>;
  setActive: (active: boolean) => void;
  changeOutput: () => void;
  readStand: () => number | undefined;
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
  const offsets = createHeardOffsets(byTimestamp);
  const contextOffset = createOutputContextOffset();
  const published = createPublishedReading();
  let reportedLatency: number | undefined = undefined;
  let standing = false;
  let reported: boolean | undefined = undefined;
  const hold = createOutputHold();
  const doubt = createOutputDoubt();
  const stand = createOutputStand();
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
    offsets.clear();
  };

  const releaseHeld = () => {
    hold.release();
    offsets.setRefills(false);
    clearSamples();
  };

  const forgetOutput = () => {
    pausedOnOutput = false;
    resumedOnKept = false;
    hold.forget();
    doubt.forget();
    releaseHeld();
  };

  const pushRenderAhead = (aheads: number[], settled: boolean) => {
    const held = hold.read();
    if (settled || held || !published.read()) {
      for (const ahead of aheads) {
        pushWithin(renderAheads, held ? held.renderAhead : ahead, sampleWindow);
      }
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

  const observeStand = (nowMs: number) => {
    const last = stand.read() === undefined ? published.read() : undefined;
    const { currentTime } = context;
    const wallSeconds = toEpochMs(nowMs) / 1000;
    if (last && offsets.fallsBehind(currentTime - wallSeconds)) {
      const slack = Math.max(0, offsets.jitter() - last.renderAhead);
      stand.observe(currentTime, wallSeconds + last.clockOffset - slack);
    }
  };

  const readSettlingMs = () =>
    runningSinceMs === undefined
      ? settleMs
      : Math.max(0, settleMs - (performance.now() - runningSinceMs));
  const first = createFirstReading(published, () =>
    byTimestamp ? readSettlingMs() : 0,
  );

  const sample = () => {
    if (context.state !== 'running') {
      return;
    }
    const nowMs = performance.now();
    stall.observe(context.currentTime, nowMs);
    if (!followRender(nowMs)) {
      stand.forbid();
      return;
    }
    contextOffset.push(context.currentTime, toEpochMs(nowMs) / 1000);
    observeStand(nowMs);
    const heard = readHeard(context, nowMs);
    const trusted = heard.reported || !reported;
    if (!stand.passes(context.currentTime, trusted, nowMs)) {
      return;
    }
    const aheads = first.read(heard, context.currentTime, nowMs);
    if (!aheads) {
      first.sampleSoon(sample);
      return;
    }
    const renderAhead = median(aheads);
    stand.allow();
    reportedLatency = readReportedLatency(context) ?? reportedLatency;
    standing = heard.standing;
    if (hearDoubt(renderAhead, heard, nowMs)) {
      return;
    }
    if (heard.reported !== reported) {
      offsets.setRefills(reported !== undefined);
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
    const delay = pushRenderAhead(aheads, offsets.push(heard));
    if (delay === undefined) {
      return;
    }
    const held = hold.read();
    published.publish({
      renderAhead: delay,
      clockOffset: held
        ? contextOffset.read() - held.renderAhead
        : offsets.read(),
      reportedLatency,
    });
  };

  const readBurst = () => {
    offsets.clear();
    contextOffset.clear();
    for (const delay of startupSampleDelaysMs) {
      setTimeout(sample, delay);
    }
  };

  const outputRest = createOutputRest(
    () => context,
    async () => {
      if (
        byTimestamp &&
        !hold.read() &&
        (await isToldElsewhere(
          () => context,
          () => published.read()?.clockOffset,
        ))
      ) {
        forgetOutput();
        readBurst();
      }
    },
  );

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
    const paused = !byTimestamp && stand.read() !== undefined;
    return standing ||
      paused ||
      render.stands() ||
      (offsets.refills() && !hold.read())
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
    first.forget();
    stand.forbid();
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
        await render.whenRenders();
      }
      sample();
    },
    whenRead: first.whenRead,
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
    leave: outputRest.leave,
    comeBack: outputRest.comeBack,
    changeOutput: forgetOutput,
    readStand: () => {
      if (stand.read() === undefined) {
        observeStand(performance.now());
      } else {
        sample();
      }
      return stand.read();
    },
    subscribe: published.subscribe,
    attach: (next) => {
      context = next;
      published.clear();
      stand.forget();
      forgetOutput();
      listen(next);
      applyState();
      outputRest.attach(next);
    },
  };
};
