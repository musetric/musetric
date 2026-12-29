import { Box } from '@mui/material';
import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';
import { type FC, useEffect, useMemo, useRef } from 'react';
import { useSubtitleCursor } from '../subtitle/useSubtitleCursor.js';
import { followLines } from './followLines.js';
import { PieceLine } from './PieceLine.js';
import { getSongLines, isLineOfPiece } from './pieceLines.js';

export type PieceWordsProps = {
  subtitle: api.subtitle.Segment[];
  piece: SongPiece;
  onChoose?: (seconds: number) => void;
};

export const PieceWords: FC<PieceWordsProps> = (props) => {
  const { subtitle, piece, onChoose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => getSongLines(subtitle), [subtitle]);
  const segments = useMemo(() => lines.map((line) => line.segment), [lines]);
  const cursor = useSubtitleCursor(segments);

  useEffect(
    () =>
      ref.current && contentRef.current
        ? followLines(ref.current, contentRef.current, cursor)
        : undefined,
    [segments, cursor],
  );

  return (
    <Box
      ref={ref}
      sx={{
        position: 'relative',
        height: '100%',
        overflowY: 'auto',
        scrollbarWidth: 'none',
        maskImage:
          'linear-gradient(transparent, black 12px, black calc(100% - 24px), transparent)',
        py: 3,
      }}
    >
      <Box ref={contentRef}>
        {lines.map((line, index) => (
          <PieceLine
            key={line.first}
            index={index}
            segment={line.segment}
            cursor={cursor}
            chosen={isLineOfPiece(line, piece)}
            onChoose={onChoose}
          />
        ))}
      </Box>
    </Box>
  );
};
