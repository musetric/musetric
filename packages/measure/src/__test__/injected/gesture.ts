import { type Engine, isPlaying } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import {
  type Gesture,
  type GestureAction,
  type GestureFrame,
  type GesturePlace,
  type GestureRun,
  type GestureView,
} from '../gestureRun.js';
import {
  type InputKey,
  type InputPoint,
  type MeasureInput,
} from '../measureInput.js';
import { pressWhileGliding, watchSounds } from './glidePress.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { isLateFlick } from './lateFlick.js';
import { setOutput } from './output.js';
import { waitForProject } from './project.js';
import { epochNow, wait, waitUntil } from './samples.js';
import { watchShownPlaces } from './shownPlaces.js';
import {
  type Box,
  findLine,
  findPlace,
  findSpectrogram,
  findTracks,
  readNextScroll,
  readTouchedWords,
  readWords,
} from './views.js';

const settleMs = 600;
const playMs = 1200;
const releaseMs = 6000;
const afterMs = 1200;
const viewMs = 700;
const pinchMs = 500;
const pinchStayMs = 300;

const lyricsPlaces: readonly GesturePlace[] = [
  'word',
  'wordOutsideLoop',
  'wordAtLineEnd',
  'wordsOfLine',
];

const showDetails = async (place: GesturePlace, input: InputBridge['send']) => {
  const show = async (key: InputKey, isShown: () => boolean) => {
    if (isShown()) {
      return;
    }
    await input({ kind: 'key', key, repeats: 0 });
    if (!(await waitUntil(isShown, viewMs))) {
      throw new Error(`The page shows no ${place}`);
    }
  };
  if (lyricsPlaces.includes(place)) {
    await show('Digit1', () => readWords().length > 0);
  }
  if (place === 'tracks') {
    await show('Digit2', () => findTracks() !== undefined);
  }
};

const readView = (engine: Engine): GestureView => {
  const state = engine.store.get();
  const { minFrequency, maxFrequency } = engine.view.pitchAxis.read();
  return {
    lineX: findLine()?.left,
    minFrequency,
    maxFrequency,
    range: state.range && {
      fromFrame: state.range.fromFrame,
      toFrame: state.range.toFrame,
    },
  };
};

const pinch = (
  action: Extract<GestureAction, { kind: 'pinch' }>,
  box: Box,
): MeasureInput => {
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const finger = (side: number) => {
    const at = (spread: number) =>
      action.along === 'time'
        ? { x: x + (side * spread * box.width) / 2, y }
        : { x, y: y + (side * spread * box.height) / 2 };
    return { from: at(action.from), to: at(action.to) };
  };
  return {
    kind: 'drag',
    pointer: 'touch',
    fingers: [finger(-1), finger(1)],
    stillMs: 0,
    durationMs: pinchMs,
    stayMs: pinchStayMs,
  };
};

const toInput = (action: GestureAction, box: Box): MeasureInput => {
  const at = (point: InputPoint) => ({
    x: box.left + box.width * point.x,
    y: box.top + box.height * point.y,
  });
  if (action.kind === 'pinch') {
    return pinch(action, box);
  }
  if (action.kind === 'wheel') {
    return { ...action, at: at({ x: 0.5, y: 0.5 }) };
  }
  if (action.kind === 'key') {
    return action;
  }
  const { from, to, ...drag } = action;
  return { ...drag, fingers: [{ from: at(from), to: at(to) }] };
};

const watchedInputs = [
  'pointerdown',
  'pointerup',
  'pointercancel',
  'keydown',
  'wheel',
] as const;

const watchGesture = (hooks: PageHooks, place: GesturePlace) => {
  const { engine } = hooks;
  const touched: GestureRun['words'][] = [];
  const inputs: GestureRun['inputs'] = [];
  const seeks: GestureRun['seeks'] = [];
  const frames: GestureFrame[] = [];
  const places = watchShownPlaces(engine);
  const listening = new AbortController();
  const listen = { capture: true, signal: listening.signal };
  for (const type of watchedInputs) {
    window.addEventListener(
      type,
      (event) => {
        const at = epochNow();
        inputs.push(
          event instanceof MouseEvent
            ? { at, type, x: event.clientX, y: event.clientY }
            : { at, type, x: 0, y: 0 },
        );
        if (event instanceof PointerEvent && lyricsPlaces.includes(place)) {
          touched.push(
            readTouchedWords(engine, place, {
              x: event.clientX,
              y: event.clientY,
            }),
          );
        }
      },
      listen,
    );
  }
  const unsubscribeSeeks = engine.seeks.subscribe((seek) => {
    seeks.push({
      at: epochNow(),
      frameIndex: seek.frameIndex,
      origin: seek.origin,
    });
  });
  const sounds = watchSounds(hooks);
  let watching = true;
  const read = () => {
    if (!watching) {
      return;
    }
    const state = engine.store.get();
    frames.push({
      at: epochNow(),
      frameIndex: engine.position.read(),
      playing: isPlaying(state),
      held: state.frozen,
      ...places.read(),
    });
    requestAnimationFrame(read);
  };
  requestAnimationFrame(read);
  return {
    touched,
    seen: {
      inputs,
      seeks,
      sounds: sounds.sounds,
      frames,
      tracksWidth: places.tracksWidth,
    },
    endInputs: () => {
      listening.abort();
    },
    stop: () => {
      watching = false;
      listening.abort();
      unsubscribeSeeks();
      sounds.stop();
    },
  };
};

const playFrom = async (
  hooks: PageHooks,
  startSeconds: number,
  stopped: boolean,
) => {
  const { engine } = hooks;
  await setOutput(hooks, 'silent');
  engine.player.seek(
    Math.round(startSeconds * engine.opened.sampleRate),
    'player',
  );
  await wait(settleMs);
  if (stopped) {
    return;
  }
  await engine.player.play();
  await wait(playMs);
};

const openLoop = async (engine: Engine, input: InputBridge['send']) => {
  await input({ kind: 'key', key: 'KeyL', repeats: 0 });
  const opened = await waitUntil(
    () => engine.store.get().range !== undefined,
    viewMs,
  );
  if (!opened) {
    throw new Error('The key of the loop opened none');
  }
  await wait(playMs);
};

const standAtLoopStart = async (engine: Engine) => {
  const { range } = engine.store.get();
  if (!range) {
    throw new Error('No loop is open');
  }
  await engine.player.stop();
  engine.player.seek(range.fromFrame, 'player');
  await wait(settleMs);
};

const scrollWaitMs = 20000;
const scrollLeadSeconds = 0.05;

const waitForScroll = async (engine: Engine) => {
  const scrolls = await waitUntil(() => {
    const at = readNextScroll();
    if (at === undefined) {
      return false;
    }
    const left = at - engine.position.read() / engine.opened.sampleRate;
    return left > 0 && left <= scrollLeadSeconds;
  }, scrollWaitMs);
  if (!scrolls) {
    throw new Error('The lyrics scrolled to no line');
  }
};

const play = async (
  hooks: PageHooks,
  gesture: Gesture,
  input: InputBridge['send'],
): Promise<GestureRun | undefined> => {
  const { engine } = hooks;
  const { store } = engine;
  const { frameCount } = store.get();
  if (frameCount === undefined) {
    throw new Error('The project has no frame count');
  }
  if (gesture.inLoop) {
    await openLoop(engine, input);
  }
  if (gesture.place === 'loopStart') {
    await standAtLoopStart(engine);
  }
  const watch = watchGesture(hooks, gesture.place);
  try {
    if (!(await waitUntil(() => watch.seen.frames.length > 0, viewMs))) {
      throw new Error('The page draws no frame: show it');
    }
    const before = readView(engine);
    if (gesture.place === 'wordAtLineEnd') {
      await waitForScroll(engine);
    }
    const box = findPlace(engine, gesture.place);
    await input(toInput(gesture.action, box));
    watch.endInputs();
    if (isLateFlick(gesture.action, watch.seen.inputs)) {
      await waitUntil(() => !store.get().frozen, releaseMs);
      return undefined;
    }
    const pressedAt = await pressWhileGliding(
      engine,
      gesture,
      input,
      watch.seen,
    );
    const [pressed, released] = watch.touched;
    if (
      gesture.place === 'wordAtLineEnd' &&
      pressed?.fromFrame === released?.fromFrame
    ) {
      throw new Error('The lyrics did not scroll under the tap');
    }
    if (!(await waitUntil(() => !store.get().frozen, releaseMs))) {
      throw new Error('The gesture still holds the song');
    }
    await wait(gesture.aloneMs ?? afterMs);
    return {
      ...watch.seen,
      pressedAt,
      sampleRate: engine.opened.sampleRate,
      frameCount,
      place: { width: box.width, height: box.height },
      pictureWidth: findSpectrogram().width,
      words: watch.touched.at(0),
      before,
      after: readView(engine),
    };
  } finally {
    watch.stop();
  }
};

const measureOnce = async (
  hooks: PageHooks,
  options: MeasureCalls['gesture'],
  input: InputBridge['send'],
): Promise<GestureRun | undefined> => {
  const { engine } = hooks;
  const { player, store } = engine;
  const { gesture } = options;
  await waitForProject(engine);
  if (store.get().range !== undefined) {
    throw new Error(
      'A loop is open in the page: close it first, a gesture would change it',
    );
  }
  if (isPlaying(store.get())) {
    await player.stop();
  }
  await showDetails(gesture.place, input);
  try {
    await playFrom(hooks, options.startSeconds, gesture.stopped);
    return await play(hooks, gesture, input);
  } finally {
    if (store.get().range !== undefined) {
      await input({ kind: 'key', key: 'KeyL', repeats: 0 });
    }
    if (isPlaying(store.get())) {
      await player.stop();
    }
  }
};

const flickAttempts = 5;

export const measureGesture = async (
  hooks: PageHooks,
  options: MeasureCalls['gesture'],
  input: InputBridge['send'],
): Promise<GestureRun> => {
  for (let count = 0; count < flickAttempts; count += 1) {
    const run = await measureOnce(hooks, options, input);
    if (run) {
      return run;
    }
  }
  throw new Error(
    `The flick came late ${flickAttempts} times: the driver is too busy to measure a glide`,
  );
};
