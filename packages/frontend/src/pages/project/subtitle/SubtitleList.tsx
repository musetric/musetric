import { Box, Stack } from '@mui/material';
import { type api } from '@musetric/api';
import { type FC, useEffect, useRef } from 'react';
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
};

export const SubtitleList: FC<SubtitleListProps> = (props) => {
  const { subtitle, pieces } = props;
  const subtitleListRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const subtitleCursor = useSubtitleCursor(subtitle);
  const centerCurrentLine = useSubtitleFollowScroll({
    subtitle,
    subtitleCursor,
    listRef: subtitleListRef,
    contentRef,
    pieces,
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
          width: '100%',
          height: '100%',
          minHeight: 0,
          position: 'relative',
          overflowX: 'hidden',
          overflowY: 'auto',
          overflowAnchor: 'none',
          scrollbarGutter: 'stable',
          cursor: 'pointer',
          '&[data-held] *': { transition: 'none' },
        }}
      >
        <Box sx={{ height: 'calc(50% - 2em)', flexShrink: 0 }} />
        <Stack ref={contentRef} sx={{ position: 'relative', flexShrink: 0 }}>
          {subtitle.map((segment, index) => (
            <SubtitleSegment
              key={`${segment.start}-${index}`}
              index={index}
              segment={segment}
              subtitleCursor={subtitleCursor}
            />
          ))}
          <SubtitleLoopHandles subtitle={subtitle} />
        </Stack>
        <Box sx={{ height: 'calc(50% - 2em)', flexShrink: 0 }} />
      </Stack>
      <SubtitleCurrentLineButton
        listRef={subtitleListRef}
        cursor={subtitleCursor}
        onClick={centerCurrentLine}
      />
    </Box>
  );
};
