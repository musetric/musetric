import { type api } from '@musetric/api';
import { type EngineState, isCountingIn } from '@musetric/engine';
import { useEffect, useLayoutEffect, useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { subscribeEnginePosition } from '../../../engine/enginePosition.js';
import { createSubtitleCursor, type SubtitleCursor } from './subtitleCursor.js';
import { getSubtitlePlace } from './subtitlePlace.js';
import { getSubtitlePlaybackTime } from './subtitlePlayback.js';

const getPlaceAt = (
  subtitle: api.subtitle.Segment[],
  frameIndex: number,
  state: EngineState,
) =>
  getSubtitlePlace(
    subtitle,
    getSubtitlePlaybackTime(frameIndex, state),
    isCountingIn(state, frameIndex) ? undefined : state.range,
    engine.opened.sampleRate,
  );

const getCurrentPlace = (subtitle: api.subtitle.Segment[]) =>
  getPlaceAt(subtitle, engine.position.read(), engine.store.get());

export const useSubtitleCursor = (
  subtitle: api.subtitle.Segment[],
): SubtitleCursor => {
  const [subtitleCursor] = useState(() =>
    createSubtitleCursor(getCurrentPlace(subtitle)),
  );

  useLayoutEffect(() => {
    subtitleCursor.setPlace(getCurrentPlace(subtitle));
  }, [subtitle, subtitleCursor]);

  useEffect(
    () =>
      subscribeEnginePosition(
        (frameIndex, state) => getPlaceAt(subtitle, frameIndex, state),
        subtitleCursor.setPlace,
      ),
    [subtitle, subtitleCursor],
  );

  return subtitleCursor;
};
