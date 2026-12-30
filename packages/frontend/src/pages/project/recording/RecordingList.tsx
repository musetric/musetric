import { Box, Stack, Typography } from '@mui/material';
import { formatDuration } from '@musetric/utils';
import {
  type FC,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { lowScreen } from '../../../components/lowScreen.js';
import { windowEdge } from '../../../components/window/windowSizes.js';
import {
  getSongProgress,
  useEnginePosition,
} from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { RecordingActions } from './RecordingActions.js';
import {
  recordingColumns,
  recordingErrorHeight,
  recordingGap,
  recordingRowHeight,
  recordingRulerHeight,
  recordingWaveLeft,
} from './recordingLayout.js';
import { RecordingRow } from './RecordingRow.js';

const aroundNameField = '10px';

const lastTickRatio = 0.98;
const endTickRatio = 0.8;

const tickSteps = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const labelCharWidth = 7;
const labelPadding = 9;

const getMinTickGap = (duration: number): number =>
  2 * (formatDuration(duration).length * labelCharWidth + labelPadding);

const getTickStep = (duration: number, width: number): number => {
  const minTickGap = getMinTickGap(duration);
  return (
    tickSteps.find((step) => (step / duration) * width >= minTickGap) ??
    tickSteps[tickSteps.length - 1]
  );
};

const getRulerTicks = (duration: number, width: number) => {
  if (duration <= 0 || width <= 0) return [];
  const step = getTickStep(duration, width);
  return Array.from(
    { length: Math.floor(duration / step) + 1 },
    (_, index) => index * step,
  )
    .map((seconds) => ({ seconds, ratio: seconds / duration }))
    .filter((tick) => tick.ratio <= lastTickRatio);
};

export type RecordingListProps = {
  compact: boolean;
  cramped: boolean;
  keyboardKeeperRef: RefObject<HTMLInputElement | null>;
};

export const RecordingList: FC<RecordingListProps> = (props) => {
  const { compact, cramped, keyboardKeeperRef } = props;
  const recordings = useEngineStore((state) => state.recordings);
  const duration = useEngineStore((state) => state.duration);
  const rulerRef = useRef<HTMLDivElement>(null);
  const [rulerWidth, setRulerWidth] = useState(0);
  const progress = useEnginePosition(getSongProgress);
  const listRef = useRef<HTMLDivElement>(null);
  const activeIndex = recordings.findIndex((recording) => recording.active);

  useLayoutEffect(() => {
    const ruler = rulerRef.current;
    if (!ruler) return undefined;
    setRulerWidth(ruler.clientWidth);
    const observer = new ResizeObserver(() => {
      setRulerWidth(ruler.clientWidth);
    });
    observer.observe(ruler);
    return () => {
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || activeIndex < 0) return;
    const rowTop = activeIndex * recordingRowHeight;
    list.scrollTop = Math.min(
      rowTop,
      Math.max(
        list.scrollTop,
        recordingRulerHeight + rowTop + recordingRowHeight - list.clientHeight,
      ),
    );
  }, [activeIndex]);

  return (
    <Stack
      sx={{
        position: 'relative',
        containerType: 'inline-size',
        minHeight: 0,
        maxHeight: '60dvh',
        [lowScreen]: { maxHeight: 'none' },
      }}
    >
      <Box
        component='input'
        ref={keyboardKeeperRef}
        type='text'
        tabIndex={-1}
        aria-hidden
        sx={{
          position: 'absolute',
          width: '1px',
          height: '1px',
          opacity: 0,
          pointerEvents: 'none',
        }}
      />
      <Box
        ref={listRef}
        sx={{
          flexShrink: 1,
          '&:has(form)': { minHeight: recordingRowHeight },
          '&:has(.Mui-error)': {
            minHeight: recordingRowHeight + recordingErrorHeight,
          },
          overflowX: 'hidden',
          overflowY: 'auto',
          scrollPaddingTop: cramped
            ? aroundNameField
            : `${recordingRulerHeight}px`,
          scrollPaddingBottom: aroundNameField,
          '& > *': { width: '100cqw' },
        }}
      >
        <Box
          sx={{
            position: 'sticky',
            top: 0,
            zIndex: 1,
            display: cramped ? 'none' : 'grid',
            gridTemplateColumns: recordingColumns,
            columnGap: `${recordingGap}px`,
            height: recordingRulerHeight,
            px: `${windowEdge}px`,
            bgcolor: 'background.paper',
            backgroundImage: 'var(--Paper-overlay)',
          }}
        >
          <Box ref={rulerRef} sx={{ gridColumn: 3, position: 'relative' }}>
            {getRulerTicks(duration, rulerWidth).map((tick) => (
              <Typography
                key={tick.seconds}
                variant='caption'
                sx={[
                  {
                    color: 'text.secondary',
                    position: 'absolute',
                    top: 2,
                    left: `${tick.ratio * 100}%`,
                    lineHeight: 1.2,
                  },
                  tick.ratio > endTickRatio
                    ? {
                        pr: 1,
                        borderRight: 1,
                        borderColor: 'divider',
                        transform: 'translateX(-100%)',
                      }
                    : { pl: 1, borderLeft: 1, borderColor: 'divider' },
                ]}
              >
                {formatDuration(tick.seconds)}
              </Typography>
            ))}
          </Box>
        </Box>
        <Box sx={{ position: 'relative' }}>
          {recordings.map((recording) => (
            <RecordingRow
              key={recording.id}
              recording={recording}
              waveHeight={compact ? 32 : 28}
            />
          ))}
          <Box
            sx={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: recordingWaveLeft,
              right: windowEdge,
              pointerEvents: 'none',
            }}
          >
            <Box
              sx={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${progress * 100}%`,
                width: '1px',
                bgcolor: 'primary.main',
              }}
            />
          </Box>
        </Box>
      </Box>
      {!cramped && (
        <Box
          sx={{
            flexShrink: 0,
            px: 1,
            pt: 1.5,
            borderTop: 1,
            borderColor: 'divider',
          }}
        >
          <RecordingActions keyboardKeeperRef={keyboardKeeperRef} />
        </Box>
      )}
    </Stack>
  );
};
