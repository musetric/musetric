import { type CursorRun } from '../runs.js';
import { median } from './median.js';

const steadyFromMs = 1500;

type Place = readonly [time: number, frame: number, ...rest: number[]];

export const checkPlayLeads = (
  run: CursorRun,
  places: readonly Place[],
): number[] => {
  const framesPerMs = run.sampleRate / 1000;
  return run.events.flatMap((event, index) => {
    const [time, kind, startFrame] = event;
    const next = run.events.at(index + 1);
    if (kind !== 'play' || next?.[1] !== 'stop') {
      return [];
    }
    const steadyFrom = time + steadyFromMs;
    const played = places.filter(
      (place) => place[0] > time && place[0] < next[0],
    );
    const steady = played.filter((place) => place[0] > steadyFrom);
    if (steady.length === 0) {
      return [];
    }
    const offset = median(
      steady.map((place) => place[1] - place[0] * framesPerMs),
    );
    const leads = played
      .filter((place) => place[0] < steadyFrom)
      .map(
        (place) =>
          place[1] - Math.max(startFrame, place[0] * framesPerMs + offset),
      );
    return [Math.max(0, ...leads) / framesPerMs];
  });
};
