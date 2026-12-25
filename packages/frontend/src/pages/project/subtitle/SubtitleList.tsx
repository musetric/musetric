import { Box, Stack } from '@mui/material';
import { type api } from '@musetric/api';
import { type TopLine } from '@musetric/interaction';
import { type FC, useEffect, useRef, useSyncExternalStore } from 'react';
import { engine } from '../../../engine/engine.js';
import { SubtitleCurrentLineButton } from './SubtitleCurrentLineButton.js';
import { SubtitleLoopHandles } from './SubtitleLoopHandles.js';
import { type SubtitlePieces } from './subtitlePieces.js';
import { SubtitleSegment } from './SubtitleSegment.js';
import { useSubtitleCursor } from './useSubtitleCursor.js';
import { useSubtitleFollowScroll } from './useSubtitleFollowScroll.js';

export type SubtitleListProps = {
  subtitle: api.subtitle.Segment[];
  pieces: SubtitlePieces;
  topLine: TopLine;
};

export const SubtitleList: FC<SubtitleListProps> = (props) => {
  const { subtitle, pieces, topLine } = props;
  const subtitleListRef = useRef<HTMLDivElement>(null);
  const topLineKept = useSyncExternalStore(
    topLine.subscribe,
    () => topLine.getIndex() !== undefined,
  );
  const subtitleCursor = useSubtitleCursor(subtitle);
  const centerCurrentLine = useSubtitleFollowScroll({
    subtitle,
    subtitleCursor,
    subtitleListRef,
    pieces,
    topLine,
  });

  useEffect(
    () =>
      engine.store.subscribe(
        (state) => state.frozen,
        (frozen) => {
          subtitleListRef.current?.toggleAttribute('data-held', frozen);
        },
      ),
    [],
  );

  return (
    <Box
      sx={{ position: 'relative', width: '100%', height: '100%', minHeight: 0 }}
    >
      <Stack
        ref={subtitleListRef}
        component='div'
        sx={{
          alignItems: 'center',
          width: '100%',
          height: '100%',
          minHeight: 0,
          position: 'relative',
          overflowX: 'hidden',
          overflowY: 'auto',
          overflowAnchor: 'none',
          scrollbarGutter: 'stable',
          '&[data-held] *': { transition: 'none' },
        }}
      >
        <Box sx={{ height: 'calc(50% - 2em)', flexShrink: 0 }} />
        {subtitle.map((segment, index) => (
          <SubtitleSegment
            key={`${segment.start}-${index}`}
            index={index}
            segment={segment}
            subtitleCursor={subtitleCursor}
          />
        ))}
        <Box
          sx={{
            flexShrink: 0,
            height: topLineKept ? '100%' : 'calc(50% - 2em)',
            transition: topLineKept ? 'none' : 'height 300ms ease-out',
          }}
        />
        <SubtitleLoopHandles subtitle={subtitle} />
      </Stack>
      <SubtitleCurrentLineButton
        listRef={subtitleListRef}
        cursor={subtitleCursor}
        topLine={topLine}
        onClick={centerCurrentLine}
      />
    </Box>
  );
};
