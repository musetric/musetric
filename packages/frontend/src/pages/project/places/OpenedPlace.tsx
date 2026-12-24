import { Box } from '@mui/material';
import { type FC } from 'react';
import { oneLineScreen } from '../mix/rowLayout.js';
import { useProjectStore } from '../store.js';
import { besideScreen } from './cardBeside.js';
import { PlaceCard } from './PlaceCard.js';

const cardWidth = 400;

const overDetailsLayout = {
  gridColumn: { md: 1 },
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
  gridRow: 1,
  maxHeight: '50dvh',
  [besideScreen]: {
    gridRow: '1 / -1',
    justifySelf: 'end',
    width: 'calc(40% - 8px)',
    maxHeight: '100%',
  },
};

export type OpenedPlaceProps = {
  overDetails: boolean;
};

export const OpenedPlace: FC<OpenedPlaceProps> = (props) => {
  const { overDetails } = props;
  const openedPlace = useProjectStore((state) => state.openedPlace);

  if (!openedPlace) {
    return undefined;
  }

  return (
    <Box
      sx={[
        {
          gridColumn: '1 / -1',
          gridRow: '1 / -1',
          alignSelf: 'start',
          justifySelf: 'center',
          display: 'flex',
          width: '100%',
          maxWidth: cardWidth,
          maxHeight: '100%',
          zIndex: 2,
        },
        overDetails ? overDetailsLayout : overPictureLayout,
      ]}
    >
      <PlaceCard place={openedPlace} />
    </Box>
  );
};
