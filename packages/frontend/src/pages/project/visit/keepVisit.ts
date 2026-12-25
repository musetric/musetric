import { type EngineState, isPlaying } from '@musetric/engine';
import { type StoreApi } from 'zustand';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useSettingsStore } from '../settings/store.js';
import { useProjectStore } from '../store.js';
import {
  bringBackVisit,
  dropBeyondEnd,
  forgetBroughtBack,
} from './bringBackVisit.js';
import { noteVisit, visitNote } from './visitNote.js';

const changeMs = 300;
const openedMs = 3000;

const noted: ((state: EngineState) => unknown)[] = [
  isPlaying,
  (state) => state.range,
  (state) => state.transposeSemitones,
  (state) => state.tempoRatio,
  (state) => state.voiceOctave,
  (state) => state.spectrogramView,
  (state) => state.expandedSpectrumLane,
  (state) => state.notesZoom,
  (state) => state.chosenSpectrumSpan,
];

const isHeld = (state: EngineState): boolean =>
  state.take !== 'none' || state.songAside !== undefined;

const subscribeValues = <State>(
  store: Pick<StoreApi<State>, 'subscribe'>,
  keys: (keyof State)[],
  onChange: () => void,
) =>
  store.subscribe((state, before) => {
    if (keys.some((key) => state[key] !== before[key])) {
      onChange();
    }
  });

const takeNote = (projectId: number) => {
  const note = visitNote.read();
  visitNote.drop();
  return note?.projectId === projectId ? note : undefined;
};

export const keepVisit = (projectId: number): (() => void) => {
  let unopened = takeNote(projectId);
  let firstWriteAt: number | undefined = undefined;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;

  if (unopened) {
    bringBackVisit(unopened);
  }

  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    if (firstWriteAt !== undefined) {
      noteVisit(projectId);
    } else if (unopened) {
      visitNote.write(unopened);
    }
  };
  const writeUnlessHeld = () => {
    if (!isHeld(engine.store.get())) {
      write();
    }
  };
  const writeSoon = () => {
    if (firstWriteAt === undefined || isHeld(engine.store.get())) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(
      writeUnlessHeld,
      Math.max(changeMs, firstWriteAt - performance.now()),
    );
  };
  const writeWhenHidden = () => {
    if (document.visibilityState === 'hidden') {
      writeUnlessHeld();
    }
  };
  const followOpening = (frameCount: number | undefined) => {
    if (frameCount === undefined) {
      firstWriteAt = undefined;
      return;
    }
    if (unopened) {
      dropBeyondEnd(frameCount);
      unopened = undefined;
    }
    firstWriteAt = performance.now() + openedMs;
    writeSoon();
  };
  const followHold = () => {
    if (!isHeld(engine.store.get())) {
      writeSoon();
    } else if (timer !== undefined) {
      write();
    }
  };

  const unsubscribes = [
    engine.store.subscribe((state) => state.frameCount, followOpening),
    engine.store.subscribe(isHeld, followHold),
    ...noted.map((select) => engine.store.subscribe(select, writeSoon)),
    engine.seeks.subscribe(writeSoon),
    subscribeValues(
      useProjectStore,
      ['detailsView', 'spectrogramOpen', 'chordsOpen'],
      writeSoon,
    ),
    subscribeValues(
      useSettingsStore,
      ['visibleTime', 'playheadRatio'],
      writeSoon,
    ),
  ];
  document.addEventListener('visibilitychange', writeWhenHidden);
  window.addEventListener('pagehide', writeUnlessHeld);

  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
    document.removeEventListener('visibilitychange', writeWhenHidden);
    window.removeEventListener('pagehide', writeUnlessHeld);
    if (routes.project.match()?.projectId === projectId) {
      writeUnlessHeld();
    } else {
      visitNote.drop();
    }
    clearTimeout(timer);
    if (unopened) {
      forgetBroughtBack();
    }
  };
};
