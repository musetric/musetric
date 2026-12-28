import { Box, ButtonBase } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';
import { type FC, useEffect, useMemo, useRef } from 'react';
import { lowFrame } from '../calibration/frameSizes.js';
import { followSeconds } from '../count/followSeconds.js';
import { followLines } from './followLines.js';
import {
  getSongLines,
  getWordsToLight,
  isLineOfPiece,
  type LitWords,
} from './pieceLines.js';

export type PieceWordsProps = {
  subtitle: api.subtitle.Segment[];
  piece: SongPiece;
  lit: LitWords;
  onChoose?: (seconds: number) => void;
};

export const PieceWords: FC<PieceWordsProps> = (props) => {
  const { subtitle, piece, lit, onChoose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => getSongLines(subtitle), [subtitle]);

  useEffect(
    () => (ref.current ? followLines(ref.current, lines) : undefined),
    [lines],
  );

  useEffect(() => {
    if (!ref.current || lit === 'none') {
      return undefined;
    }
    const mark = lit === 'count' ? 'data-warm' : 'data-sung';
    const { first, starts } = getWordsToLight(lines, piece, lit);
    const words = [...ref.current.querySelectorAll('button > span')].slice(
      first,
      first + starts.length,
    );
    let shown = -1;
    const stop = followSeconds((seconds) => {
      const sung = starts.findLastIndex((start) => start <= seconds);
      if (sung === shown) {
        return;
      }
      shown = sung;
      for (const [index, word] of words.entries()) {
        word.toggleAttribute(mark, index <= sung);
      }
    });
    return () => {
      stop();
      for (const word of words) {
        word.removeAttribute(mark);
      }
    };
  }, [lines, piece, lit]);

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
      {lines.map((line) => {
        const chosen = isLineOfPiece(line, piece);
        return (
          <ButtonBase
            key={line.first}
            disableRipple
            disabled={!onChoose}
            aria-current={chosen}
            onClick={() => {
              onChoose?.(line.start);
            }}
            sx={(theme) => ({
              display: 'block',
              width: '100%',
              px: 2,
              py: 1.5,
              textAlign: 'center',
              fontSize: { xs: 17, md: 19 },
              fontWeight: 700,
              lineHeight: 1.32,
              color: chosen ? 'text.primary' : 'text.disabled',
              bgcolor: chosen
                ? alpha(theme.palette.primary.main, 0.16)
                : undefined,
              '& [data-sung]': { color: 'primary.main' },
              '& [data-warm]': { color: 'text.primary' },
              [lowFrame]: { fontSize: 'clamp(14px, 2.4vw, 17px)' },
            })}
          >
            {line.words.map((word, index) => (
              <Box key={index} component='span'>
                {index > 0 && ' '}
                {word.text}
              </Box>
            ))}
          </ButtonBase>
        );
      })}
    </Box>
  );
};
