import { Box, Slider, sliderClasses, Stack, Typography } from '@mui/material';
import {
  type EngineRange,
  type EngineState,
  getTrackProgress,
  isLoopFixed,
} from '@musetric/engine';
import { keepNearbyTouches } from '@musetric/interaction';
import { type FC, useLayoutEffect, useRef } from 'react';
import { formatDuration } from '../../../common/formatDuration.js';
import { engine } from '../../../engine/engine.js';
import { subscribeEnginePosition } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { LoopClosing, useClosedLoop } from '../loop/LoopClosing.js';
import { LoopLane } from '../loop/LoopLane.js';
import { LoopSongLine } from '../loop/LoopSongLine.js';
import { LoopTries } from '../loop/LoopTries.js';
import { useSingleRow } from './singleRow.js';
import { useSeekDrag } from './useSeekDrag.js';

const progressScale = 1000;
const rowHeight = 40;

const getPosition = (frameIndex: number, state: EngineState) =>
  Math.round(getTrackProgress(frameIndex, state.frameCount) * progressScale);

const getCurrentTime = (frameIndex: number, state: EngineState) =>
  formatDuration(
    getTrackProgress(frameIndex, state.frameCount) * state.duration,
  );

const writePosition = (slider: HTMLElement, position: number) => {
  const percent = `${(position * 100) / progressScale}%`;
  const track = slider.querySelector<HTMLElement>(`.${sliderClasses.track}`);
  const thumb = slider.querySelector<HTMLElement>(`.${sliderClasses.thumb}`);
  const input = slider.querySelector('input');
  if (track) track.style.width = percent;
  if (thumb) thumb.style.left = percent;
  if (input) {
    input.value = String(position);
    input.setAttribute('aria-valuenow', String(position));
  }
};

type SongProgressProps = {
  closedLoop: EngineRange | undefined;
  onLoopGone: () => void;
};

const SongProgress: FC<SongProgressProps> = (props) => {
  const { closedLoop, onLoopGone } = props;
  const ref = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLSpanElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const frameCount = useEngineStore((state) => state.frameCount);
  const duration = useEngineStore((state) => state.duration);
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const disabled = !frameCount || realtimeFailed;
  useSeekDrag({ elementRef: ref, origin: 'playerProgress', disabled });

  useLayoutEffect(() => {
    const slider = sliderRef.current;
    const time = timeRef.current;
    if (!slider || !time) return;
    let queued = false;
    let position = -1;
    const write = () => {
      queued = false;
      const frameIndex = engine.position.read();
      const state = engine.store.get();
      const next = getPosition(frameIndex, state);
      if (next !== position) {
        position = next;
        writePosition(slider, position);
      }
      const text = getCurrentTime(frameIndex, state);
      if (time.textContent !== text) {
        time.textContent = text;
      }
    };
    const queue = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(write);
    };
    write();
    const unsubscribes = [
      subscribeEnginePosition(getPosition, queue),
      subscribeEnginePosition(getCurrentTime, queue),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);

  return (
    <Stack
      ref={keepNearbyTouches}
      direction='row'
      sx={{ alignItems: 'center', gap: 2, height: rowHeight }}
    >
      <Typography
        ref={timeRef}
        variant='caption'
        sx={{
          color: 'text.secondary',
          flexShrink: 0,
          fontVariantNumeric: 'tabular-nums',
        }}
      />
      <Box
        ref={ref}
        sx={{ flexGrow: 1, mx: 1.5, position: 'relative', display: 'flex' }}
      >
        <Slider
          ref={sliderRef}
          min={0}
          max={progressScale}
          value={getPosition(engine.position.read(), engine.store.get())}
          disabled={disabled}
          tabIndex={-1}
          size='small'
          sx={{
            pointerEvents: 'none',
            '& .MuiSlider-thumb': {
              color: 'primary.main',
              transitionProperty: 'box-shadow',
            },
            '& .MuiSlider-track': {
              color: 'primary.main',
              transitionProperty: 'none',
            },
          }}
        />
        {closedLoop && <LoopClosing range={closedLoop} onEnd={onLoopGone} />}
      </Box>
      <Typography
        variant='caption'
        sx={{
          color: 'text.secondary',
          flexShrink: 0,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {formatDuration(duration)}
      </Typography>
    </Stack>
  );
};

export const PlayerProgress: FC = () => {
  const looping = useEngineStore((state) => state.range !== undefined);
  const fixed = useEngineStore(isLoopFixed);
  const singleRow = useSingleRow();
  const { closed, forget } = useClosedLoop();

  return looping ? (
    <Stack direction='row' sx={{ height: rowHeight, gap: 2 }}>
      {(!fixed || singleRow) && (
        <Box ref={keepNearbyTouches} sx={{ flex: '1 1 0', minWidth: 0 }}>
          <LoopSongLine />
          <LoopLane />
        </Box>
      )}
      {fixed && <LoopTries />}
    </Stack>
  ) : (
    <SongProgress closedLoop={closed} onLoopGone={forget} />
  );
};
