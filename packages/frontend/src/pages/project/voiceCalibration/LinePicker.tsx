import { alpha, Box, ButtonBase } from '@mui/material';
import { type FC, useEffect, useRef } from 'react';
import { type SongLine } from './pieceLines.js';

const shownAbove = 40;

export type LinePickerProps = {
  lines: readonly SongLine[];
  picked: readonly SongLine[];
  onPick: (seconds: number) => void;
};

export const LinePicker: FC<LinePickerProps> = (props) => {
  const { lines, picked, onPick } = props;
  const ref = useRef<HTMLDivElement>(null);
  const pickedStarts = new Set(picked.map((line) => line.start));

  useEffect(() => {
    const list = ref.current;
    const first = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (list && first) {
      list.scrollTop = first.offsetTop - shownAbove;
    }
  }, []);

  return (
    <Box
      ref={ref}
      sx={{
        position: 'relative',
        flex: '1 1 0',
        minHeight: 0,
        width: '100%',
        overflowY: 'auto',
      }}
    >
      {lines.map((line) => {
        const taken = pickedStarts.has(line.start);
        return (
          <ButtonBase
            key={line.start}
            aria-pressed={taken}
            onClick={() => {
              onPick(line.start);
            }}
            sx={(theme) => ({
              display: 'block',
              width: '100%',
              p: 1.5,
              fontFamily: 'inherit',
              fontSize: { xs: 17, md: 19 },
              fontWeight: 700,
              lineHeight: 1.35,
              color: taken ? 'text.primary' : 'text.disabled',
              bgcolor: taken
                ? alpha(theme.palette.primary.main, 0.2)
                : undefined,
            })}
          >
            {line.text}
          </ButtonBase>
        );
      })}
    </Box>
  );
};
