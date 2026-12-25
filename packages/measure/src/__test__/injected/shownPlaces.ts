import { type Engine } from '@musetric/engine';
import { type GestureFrame } from '../gestureRun.js';
import {
  findLoopLane,
  findProgressInput,
  findTracks,
  readProgressRatio,
  readTracksPlayed,
} from './views.js';

const readShift = (element: HTMLElement) =>
  new DOMMatrixReadOnly(element.style.transform).m41;

const readEdge = (place: Element, edge: 'from' | 'to') => {
  const handle = place.querySelector(
    `[data-piece-edge="${edge}"]`,
  )?.parentElement;
  return handle ? readShift(handle) : undefined;
};

const readLoopRatio = (
  engine: Engine,
  place: Element,
  x: number,
): number | undefined => {
  const { range, frameCount } = engine.store.get();
  const from = readEdge(place, 'from');
  const to = readEdge(place, 'to');
  if (!range || !frameCount || from === undefined || to === undefined) {
    return undefined;
  }
  const share = (x - from) / (to - from);
  const length = range.toFrame - range.fromFrame;
  return (range.fromFrame + share * length) / frameCount;
};

const readLane = (engine: Engine): number | undefined => {
  const lane = findLoopLane();
  const cursor = [...(lane?.children ?? [])].find(
    (part) => part instanceof HTMLElement && part.style.visibility !== '',
  );
  return lane &&
    cursor instanceof HTMLElement &&
    cursor.style.visibility === 'visible'
    ? readLoopRatio(engine, lane, readShift(cursor))
    : undefined;
};

const loopSettleMs = 500;

type ShownPlaces = Pick<GestureFrame, 'bar' | 'tracks'>;

export const watchShownPlaces = (engine: Engine) => {
  const tracks = findTracks();
  const tracksWidth = tracks?.getBoundingClientRect().width;
  let { range, viewWindow } = engine.store.get();
  let changedAt = -Infinity;

  const readSong = (): ShownPlaces => {
    const input = findProgressInput();
    return {
      bar: input && readProgressRatio(input),
      tracks: tracks && tracksWidth && readTracksPlayed(tracks) / tracksWidth,
    };
  };

  return {
    tracksWidth,
    read: (): ShownPlaces => {
      const state = engine.store.get();
      const now = performance.now();
      if (state.range !== range || state.viewWindow !== viewWindow) {
        changedAt = now;
      }
      ({ range, viewWindow } = state);
      if (!range) {
        return readSong();
      }
      if (now - changedAt < loopSettleMs) {
        return {};
      }
      return {
        bar: readLane(engine),
        tracks:
          tracks && readLoopRatio(engine, tracks, readTracksPlayed(tracks)),
      };
    },
  };
};
