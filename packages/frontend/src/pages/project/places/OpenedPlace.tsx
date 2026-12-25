import { Box } from '@mui/material';
import { type FC } from 'react';
import { oneLineScreen } from '../mix/rowLayout.js';
import { useProjectStore } from '../store.js';
import { besideScreen } from './cardBeside.js';
import { PlaceCard } from './PlaceCard.js';

const cardWidth = 400;

const overPageLayout = {
  alignSelf: 'start',
  justifySelf: 'center',
  maxHeight: '100%',
};

const overLyricsLayout = {
  alignSelf: 'center',
  flexShrink: 1,
  minHeight: 0,
  mt: { md: 1 },
  [oneLineScreen]: { width: 'calc(100% - 8px)', mt: 0 },
};

const overTracksLayout = {
  ...overPageLayout,
  gridColumn: { xs: '1 / -1', md: 1 },
  gridRow: { xs: '1 / 3', md: 2 },
  mt: { md: 1 },
  [oneLineScreen]: {
    gridColumn: 1,
    gridRow: '1 / -1',
    width: 'calc(100% - 8px)',
    mt: 0,
  },
};

const overPictureLayout = {
  ...overPageLayout,
  gridColumn: '1 / -1',
  gridRow: 1,
  maxHeight: '50dvh',
  [besideScreen]: {
    gridRow: '1 / -1',
    justifySelf: 'end',
    width: 'calc(40% - 8px)',
    maxHeight: '100%',
  },
};

const layouts = {
  lyrics: overLyricsLayout,
  tracks: overTracksLayout,
  picture: overPictureLayout,
};

export type OpenedPlaceProps = {
  over: keyof typeof layouts;
};

export const OpenedPlace: FC<OpenedPlaceProps> = (props) => {
  const { over } = props;
  const openedPlace = useProjectStore((state) => state.openedPlace);

  if (!openedPlace) {
    return undefined;
  }

  return (
    <Box
      sx={[
        {
          display: 'flex',
          width: '100%',
          maxWidth: cardWidth,
          zIndex: 2,
        },
        layouts[over],
      ]}
    >
      <PlaceCard place={openedPlace} />
    </Box>
  );
};
