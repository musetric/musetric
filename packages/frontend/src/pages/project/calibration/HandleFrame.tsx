import { Box, Button } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import {
  heightAroundContent,
  sheetBottomPadding,
  sheetMaxHeight,
  windowHeight,
} from '../../../components/window/windowSizes.js';
import { lowFrame, wideFrame } from './frameSizes.js';

const aroundWindow = 16;

const sheetHeight = `min(664px, calc(${sheetMaxHeight} - ${windowHeight.head + windowHeight.above}px - ${sheetBottomPadding}))`;

const wideHeight = `min(440px, calc(var(--visible-height, 100dvh) - ${heightAroundContent + aroundWindow}px))`;

export type FrameAction = {
  label: string;
  icon?: ReactNode;
  next: boolean;
  onClick?: () => void;
};

export type HandleFrameProps = {
  handle: ReactNode;
  picture: ReactNode;
  words?: ReactNode;
  songLine?: ReactNode;
  sound: FrameAction;
  wayOn: FrameAction;
};

export const HandleFrame: FC<HandleFrameProps> = (props) => {
  const { handle, picture, words, songLine, sound, wayOn } = props;

  return (
    <Box
      sx={{
        display: 'grid',
        height: sheetHeight,
        columnGap: { xs: 6, md: 8 },
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateRows: 'auto 136px minmax(0, 1fr) auto auto',
        gridTemplateAreas: '"handle" "picture" "words" "songLine" "actions"',
        [wideFrame]: {
          height: wideHeight,
          gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
          gridTemplateRows: 'auto minmax(0, 1fr) auto auto',
          gridTemplateAreas:
            '"picture handle" "words ." "words songLine" "words actions"',
        },
      }}
    >
      <Box sx={{ gridArea: 'handle' }}>{handle}</Box>
      <Box
        sx={{
          gridArea: 'picture',
          mt: 2,
          [wideFrame]: { height: 136, mt: 0 },
          [lowFrame]: { height: 128 },
          ...(!words && {
            gridRowEnd: 'words-end',
            [wideFrame]: { gridRowEnd: 'words-end', mt: 0 },
          }),
        }}
      >
        {picture}
      </Box>
      {words && <Box sx={{ gridArea: 'words', pt: 2 }}>{words}</Box>}
      {songLine && <Box sx={{ gridArea: 'songLine' }}>{songLine}</Box>}
      <Box
        sx={{
          gridArea: 'actions',
          pt: 2,
          gap: 2,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        }}
      >
        {[sound, wayOn].map((action, index) => (
          <Button
            key={index}
            variant={action.next ? 'contained' : 'text'}
            size='large'
            startIcon={action.icon}
            disabled={!action.onClick}
            onClick={action.onClick}
            sx={{
              px: 1,
              height: 46,
              whiteSpace: 'nowrap',
              [lowFrame]: { fontSize: 'clamp(13px, 2.2vw, 1rem)' },
              ...(!action.next && { bgcolor: 'action.selected' }),
            }}
          >
            {action.label}
          </Button>
        ))}
      </Box>
    </Box>
  );
};
