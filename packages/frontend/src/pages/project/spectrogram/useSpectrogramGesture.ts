import {
  type EngineState,
  getFrequencyRange,
  getNoteShiftSemitones,
  isPlaying,
  isRecording,
} from '@musetric/engine';
import { createLookAside, type LookAside } from '@musetric/interaction';
import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { subscribeForeignSeek } from '../../../engine/foreignSeek.js';
import { createInteractionFreeze } from '../../../engine/interactionFreeze.js';
import { playHaptic } from '../haptics.js';
import { setLoopViewWindow } from '../loop/loopView.js';
import { useSettingsStore } from '../settings/store.js';
import {
  createSpectrogramGesture,
  type SpectrogramGestureContext,
  type SpectrogramGestureControls,
} from './createSpectrogramGesture.js';

const isMoving = (state: EngineState): boolean =>
  isPlaying(state) || isRecording(state);

export const useSpectrogramGesture = (
  elementRef: RefObject<HTMLDivElement | null>,
) => {
  const lookAsideRef = useRef<LookAside>(undefined);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    const { sampleRate } = engine.opened;
    const freeze = createInteractionFreeze();
    let requestedFrameIndex = Math.round(engine.position.read());

    const lookAside = createLookAside({
      readAside: () => engine.store.get().asideSemitones,
      setAside: engine.view.setAsideSemitones,
      isMoving: () => isMoving(engine.store.get()),
      subscribeMoving: (callback) => engine.store.subscribe(isMoving, callback),
    });
    lookAsideRef.current = lookAside;

    const context: SpectrogramGestureContext = {
      getSampleRate: () => sampleRate,
      getFrameCount: () => engine.store.get().frameCount ?? 0,
      getFrameIndex: () => engine.position.read(),
      getVisibleTime: () => useSettingsStore.getState().visibleTime,
      getPlayheadRatio: () => useSettingsStore.getState().playheadRatio,
      getViewWindow: () => engine.store.get().viewWindow,
      getRange: () => engine.store.get().range,
      getMinFrequency: () => getFrequencyRange(engine.store.get()).minFrequency,
      getMaxFrequency: () => getFrequencyRange(engine.store.get()).maxFrequency,
      getFrequencyBandCount: () => {
        const state = engine.store.get();
        return state.spectrogramView === 'spectrum' &&
          state.expandedSpectrumLane === 'none'
          ? 2
          : 1;
      },
    };

    const controls: SpectrogramGestureControls = {
      setVisibleTime: (visibleTime) => {
        const settings = useSettingsStore.getState();
        if (settings.visibleTime !== visibleTime) {
          settings.setVisibleTime(visibleTime);
        }
        lookAside.touch();
      },
      setViewWindow: (viewWindow) => {
        setLoopViewWindow(viewWindow);
        lookAside.touch();
      },
      setFrequencyRange: (range, movement) => {
        if (movement === 'pan') {
          engine.view.moveFrequencyRange(range);
        } else {
          engine.view.chooseFrequencyRange(range);
        }
      },
      seek: (frameIndex) => {
        const roundedFrameIndex = Math.round(frameIndex);
        if (roundedFrameIndex === requestedFrameIndex) return;
        requestedFrameIndex = roundedFrameIndex;
        engine.player.seek(roundedFrameIndex, 'spectrogramVisualization');
      },
      setFreeze: (shouldFreeze) => {
        if (!shouldFreeze) {
          freeze.release();
          lookAside.release();
          return;
        }
        lookAside.hold();
        if (freeze.freeze()) {
          requestedFrameIndex = Math.round(engine.position.read());
        }
      },
      onLimit: () => {
        playHaptic('detent');
      },
    };

    const gesture = createSpectrogramGesture({ element, context, controls });

    const unsubscribeSeek = subscribeForeignSeek(
      'spectrogramVisualization',
      (seekEvent) => {
        requestedFrameIndex = Math.round(seekEvent.frameIndex);
        if (!engine.store.get().viewWindow) {
          gesture.abort();
        }
        if (seekEvent.origin === 'playhead') {
          lookAside.touch();
        } else if (seekEvent.origin !== 'playbackEnd') {
          lookAside.end();
        }
      },
    );

    const unsubscribePitchAxis = engine.store.subscribe(
      (state) => `${state.spectrogramView}:${getNoteShiftSemitones(state)}`,
      () => {
        gesture.endAxis('y');
      },
    );

    return () => {
      unsubscribePitchAxis();
      unsubscribeSeek();
      gesture.dispose();
      freeze.release();
      lookAside.dispose();
      lookAsideRef.current = undefined;
    };
  }, [elementRef]);

  return useCallback(() => {
    lookAsideRef.current?.comeBack();
  }, []);
};
