import { alpha, Box } from '@mui/material';
import { type api } from '@musetric/api';
import { type FC, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type SubtitleCursor } from './subtitleCursor.js';
import { SubtitleLoopBand } from './SubtitleLoopBand.js';
import {
  getSubtitleLoopWordsKey,
  parseSubtitleLoopWordsKey,
} from './subtitleLoopBands.js';
import { SubtitleSegmentText } from './SubtitleSegmentText.js';
import { useSubtitleSegmentStatus } from './useSubtitleSegmentStatus.js';

export type SubtitleSegmentProps = {
  index: number;
  segment: api.subtitle.Segment;
  subtitleCursor: SubtitleCursor;
};

export const SubtitleSegment: FC<SubtitleSegmentProps> = (props) => {
  const { index, segment, subtitleCursor } = props;
  const loopedKey = useEngineStore((state) =>
    getSubtitleLoopWordsKey(segment, state, engine.opened.sampleRate),
  );
  const loopedWords = parseSubtitleLoopWordsKey(loopedKey);
  const ref = useRef<HTMLDivElement>(null);
  useSubtitleSegmentStatus(ref, index, segment, subtitleCursor);

  return (
    <Box
      ref={ref}
      data-subtitle-segment-index={index}
      data-subtitle-segment-status={subtitleCursor.getSegmentStatus(index)}
      sx={(theme) => ({
        py: 1,
        px: 4,
        '@media (any-pointer: coarse)': { pl: 8, pr: 6 },
        alignSelf: 'stretch',
        display: 'flex',
        justifyContent: 'center',
        position: 'relative',
        isolation: 'isolate',
        bgcolor:
          loopedKey === 'all'
            ? alpha(theme.palette.primary.main, 0.14)
            : undefined,
      })}
    >
      {loopedWords && <SubtitleLoopBand words={loopedWords} />}
      <SubtitleSegmentText segment={segment} />
    </Box>
  );
};
