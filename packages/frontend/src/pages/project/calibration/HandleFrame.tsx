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

const underPicture = 130;

const lowPictureHeight = `min(128px, calc(${wideHeight} - ${underPicture}px))`;

export type CalibrationAction = {
  label: string;
  onClick?: () => void;
};

export type FrameAction = CalibrationAction & {
  icon?: ReactNode;
  next: boolean;
};

export type HandleFrameProps = {
  fits?: boolean;
  handle: ReactNode;
  picture: ReactNode;
  words?: ReactNode;
  songLine?: ReactNode;
  sound: FrameAction;
  wayOn: FrameAction;
};

export const HandleFrame: FC<HandleFrameProps> = (props) => {
  const { fits = false, handle, picture, words } = props;
  const { songLine, sound, wayOn } = props;
  const pictureHeight = fits ? 'auto' : 136;

  return (
    <Box
      sx={{
        display: 'grid',
        height: fits ? 'auto' : sheetHeight,
        columnGap: { xs: 6, md: 8 },
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateRows: fits
          ? 'repeat(5, auto)'
          : 'auto 136px minmax(0, 1fr) auto auto',
        gridTemplateAreas: '"handle" "picture" "words" "songLine" "actions"',
        [wideFrame]: {
          height: fits ? 'auto' : wideHeight,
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
          mt: fits ? 0 : 2,
          [wideFrame]: { height: pictureHeight, mt: 0 },
          [lowFrame]: { height: fits ? 'auto' : lowPictureHeight },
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
