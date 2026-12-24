import { type SubtitlePlace } from './subtitlePlace.js';
import { type SubtitleSegmentStatus } from './subtitleTiming.js';

type UnsubscribeSubtitleCursor = () => void;

export type SubtitleCursor = {
  getActiveSegmentIndex: () => number;
  getSegmentStatus: (segmentIndex: number) => SubtitleSegmentStatus;
  setPlace: (place: SubtitlePlace) => void;
  subscribeActiveSegmentIndex: (
    callback: () => void,
  ) => UnsubscribeSubtitleCursor;
  subscribeSegmentStatus: (
    segmentIndex: number,
    callback: () => void,
  ) => UnsubscribeSubtitleCursor;
};

export const createSubtitleCursor = (
  initialPlace: SubtitlePlace,
): SubtitleCursor => {
  let place = initialPlace;
  const activeSegmentIndexCallbacks = new Set<() => void>();
  const segmentStatusCallbacks = new Map<number, Set<() => void>>();

  const notifySegmentStatusCallbacks = (
    startIndex: number,
    endIndex: number,
  ) => {
    for (
      let segmentIndex = startIndex;
      segmentIndex <= endIndex;
      segmentIndex += 1
    ) {
      const callbacks = segmentStatusCallbacks.get(segmentIndex);
      callbacks?.forEach((callback) => {
        callback();
      });
    }
  };

  return {
    getActiveSegmentIndex: () => (place.lit ? place.pastCount : -1),
    getSegmentStatus: (segmentIndex) => {
      if (segmentIndex < place.pastCount) return 'past';
      if (segmentIndex === place.pastCount && place.lit) return 'active';
      return 'future';
    },
    setPlace: (nextPlace) => {
      const { pastCount, lit } = nextPlace;
      if (pastCount === place.pastCount && lit === place.lit) return;

      const startIndex = Math.min(place.pastCount, pastCount);
      const endIndex = Math.max(place.pastCount, pastCount);
      place = nextPlace;
      activeSegmentIndexCallbacks.forEach((callback) => {
        callback();
      });
      notifySegmentStatusCallbacks(startIndex, endIndex);
    },
    subscribeActiveSegmentIndex: (callback) => {
      activeSegmentIndexCallbacks.add(callback);
      return () => {
        activeSegmentIndexCallbacks.delete(callback);
      };
    },
    subscribeSegmentStatus: (segmentIndex, callback) => {
      const callbacks =
        segmentStatusCallbacks.get(segmentIndex) ?? new Set<() => void>();
      callbacks.add(callback);
      segmentStatusCallbacks.set(segmentIndex, callbacks);

      return () => {
        callbacks.delete(callback);
        if (callbacks.size === 0) {
          segmentStatusCallbacks.delete(segmentIndex);
        }
      };
    },
  };
};
