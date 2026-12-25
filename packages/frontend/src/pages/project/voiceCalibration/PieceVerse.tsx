import { Box } from '@mui/material';
import { type FC, useEffect, useRef } from 'react';
import { lowFrame } from '../calibration/frameSizes.js';
import { followSeconds } from '../count/followSeconds.js';
import { type SongLine } from './pieceLines.js';

export type PieceVerseProps = {
  lines: readonly SongLine[];
  singing: boolean;
};

export const PieceVerse: FC<PieceVerseProps> = (props) => {
  const { lines, singing } = props;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const verse = ref.current;
    if (!verse || !singing) {
      return undefined;
    }
    const words = [...verse.querySelectorAll('span')];
    const starts = lines.flatMap((line) =>
      line.words.map((word) => word.start),
    );
    let shown = -1;
    const stop = followSeconds((seconds) => {
      const sung = starts.findLastIndex((start) => start <= seconds);
      if (sung === shown) {
        return;
      }
      shown = sung;
      for (const [index, word] of words.entries()) {
        word.toggleAttribute('data-sung', index <= sung);
      }
      words[Math.max(0, sung)].scrollIntoView({ block: 'nearest' });
    });
    return () => {
      stop();
      for (const word of words) {
        word.removeAttribute('data-sung');
      }
    };
  }, [lines, singing]);

  return (
    <Box
      ref={ref}
      sx={{
        flex: '1 1 0',
        minHeight: 0,
        width: '100%',
        overflowY: 'auto',
        textAlign: 'center',
        fontSize: { xs: 18, md: 20 },
        fontWeight: 700,
        lineHeight: 1.4,
        [lowFrame]: { fontSize: 'clamp(14px, 2.4vw, 18px)' },
        ...(singing && {
          color: 'text.disabled',
          '& [data-sung]': { color: 'primary.main' },
        }),
      }}
    >
      {lines.map((line) => (
        <Box key={line.start}>
          {line.words.map((word, index) => (
            <span key={index}>
              {index > 0 && ' '}
              {word.text}
            </span>
          ))}
        </Box>
      ))}
    </Box>
  );
};
