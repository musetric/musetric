import {
  type EngineRange,
  type EngineState,
  getActiveRecording,
  getOutputKind,
  getOutputLatencyFrameCount,
} from '@musetric/engine';
import { engine } from '../engine/engine.js';
import { pageLog } from './pageLog.js';

const settleMs = 1_000;
const leastLatencyChangeMs = 10;

const toSeconds = (frames: number) =>
  Number((frames / engine.opened.sampleRate).toFixed(3));

const readLatencyMs = (state: EngineState) =>
  Math.round(toSeconds(getOutputLatencyFrameCount(state)) * 1000);

const describeClicks = (state: EngineState) =>
  state.calibrationClicks
    .map((click, index) => {
      const late = state.calibrationHeard[index];
      const tone = state.calibrationTones.at(index);
      return [
        click,
        late !== undefined && `${Math.round(toSeconds(late) * 1000)} ms`,
        tone !== undefined && `tone ${tone.toFixed(2)}`,
      ]
        .filter(Boolean)
        .join(' ');
    })
    .join(', ');

const describeRange = (range: EngineRange | undefined) =>
  range && `${toSeconds(range.fromFrame)}-${toSeconds(range.toFrame)} s`;

type Shown = Record<string, string | number | boolean | undefined>;

const describeState = (state: EngineState, shownLatencyMs: number): Shown => ({
  project: state.statuses.project,
  realtime: state.statuses.realtime,
  player: state.statuses.player,
  picture: state.statuses.spectrogram,
  leadWave: state.statuses.waveform.lead,
  recordingWave: state.statuses.waveform.recording,
  motion: state.motion,
  playing: state.transport.playing,
  recording: state.transport.recording,
  busy: state.transport.busy,
  buffering: state.transport.buffering,
  take: state.take,
  takeRefusal: state.takeRefusal,
  routeStop:
    state.routeStop && `${state.routeStop.run}, ${state.routeStop.device}`,
  takeLostSeconds: Math.ceil(state.takeLostSeconds),
  takeUndelivered: state.takeUndelivered,
  frozen: state.frozen,
  songSeconds: state.frameCount && toSeconds(state.frameCount),
  view: state.spectrogramView,
  lane: state.expandedSpectrumLane,
  recordings: state.recordings.length,
  activeRecording: getActiveRecording(state)?.id,
  loopTries: state.loopTries.length,
  loopTryPhase: state.loopTryPhase,
  key: state.transposeSemitones,
  tempo: state.tempoRatio,
  output: getOutputKind(state),
  outputRunning: state.outputRunning,
  outputStanding: state.outputStanding,
  outputClosed: state.outputClosed,
  outputLatencyMs: shownLatencyMs,
  notice: state.realtimeNotice,
  microphone: state.microphoneAccess.status,
  microphonePreparing: state.microphonePreparing,
  calibrating: state.calibrating,
  calibrationError: state.calibrationError,
  latency: state.latencySource,
  latencyConfirmed: state.latencyConfirmed,
  voiceLevelSet: state.voiceLevel.set,
  ownVoice: state.monitoring.status,
  metronome: state.metronomeEnabled,
  solo: state.solo?.tracks.join('+'),
});

const describeChange = (before: Shown, after: Shown) =>
  Object.keys(after)
    .filter((name) => before[name] !== after[name])
    .map((name) => `${name} ${after[name] ?? 'none'}`)
    .join(', ');

export const logEngineState = (): void => {
  const { opened, store, seeks } = engine;
  let latencyMs = readLatencyMs(store.get());
  let shown = describeState(store.get(), latencyMs);
  pageLog.write(
    `engine ${opened.engine} at ${opened.sampleRate} Hz: ${describeChange({}, shown)}`,
  );
  store.subscribeState((state) => {
    const nextLatencyMs = readLatencyMs(state);
    if (Math.abs(nextLatencyMs - latencyMs) >= leastLatencyChangeMs) {
      latencyMs = nextLatencyMs;
    }
    const next = describeState(state, latencyMs);
    const change = describeChange(shown, next);
    shown = next;
    if (change !== '') {
      pageLog.write(`engine: ${change}`);
    }
  });

  let latencyBefore = store.get().latencySource;
  store.subscribe(
    (state) => state.calibrating,
    (calibrating) => {
      const state = store.get();
      if (calibrating) {
        latencyBefore = state.latencySource;
        return;
      }
      pageLog.write(
        `engine: clicks from latency ${latencyBefore}: ${describeClicks(state)}; shown ${readLatencyMs(state)} ms`,
      );
    },
  );

  let loopMoved: ReturnType<typeof setTimeout> | undefined = undefined;
  store.subscribe(
    (state) => state.range,
    () => {
      loopMoved ??= setTimeout(() => {
        loopMoved = undefined;
        const loop = describeRange(store.get().range);
        pageLog.write(`engine: loop ${loop ?? 'none'}`);
      }, settleMs);
    },
  );

  let sought: ReturnType<typeof setTimeout> | undefined = undefined;
  let seekCount = 0;
  seeks.subscribe(() => {
    seekCount += 1;
    sought ??= setTimeout(() => {
      const { frameIndex, origin } = seeks.read();
      pageLog.write(
        `sought to ${toSeconds(frameIndex)} s by ${origin}, ${seekCount} times`,
      );
      sought = undefined;
      seekCount = 0;
    }, settleMs);
  });
};
