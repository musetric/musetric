import { Box } from '@mui/material';
import { type FC } from 'react';
import { oneLineScreen } from '../mix/rowLayout.js';
import { OpenedPlace } from '../places/OpenedPlace.js';
import { useProjectStore } from '../store.js';
import { Subtitle } from '../subtitle/Subtitle.js';
import { subtitleRowHeight } from '../subtitle/subtitleLetters.js';
import { ProjectTracksVisualization } from './ProjectTracksVisualization.js';

const underCardLayout = {
  gridColumn: { xs: '1 / -1', md: 1 },
  gridRow: { xs: '1 / 3', md: 2 },
  [oneLineScreen]: { gridColumn: 1, gridRow: '1 / -1' },
  gap: 0.5,
  pointerEvents: 'none',
  '& > *': { pointerEvents: 'auto' },
};

export const ProjectDetails: FC = () => {
  const detailsView = useProjectStore((state) => state.detailsView);
  const underCard = useProjectStore(
    (state) => state.spectrogramOpen && state.openedPlace !== undefined,
  );

  if (!detailsView) {
    return undefined;
  }

  const lyrics = detailsView === 'text';

  return (
    <Box
      sx={[
        {
          gridArea: 'details',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          minWidth: 0,
        },
        lyrics && underCard && underCardLayout,
      ]}
    >
      {lyrics && underCard && <OpenedPlace over='lyrics' />}
      <Box
        sx={(theme) => ({
          flex: '1 1 0',
          minHeight:
            lyrics && underCard
              ? `calc(${subtitleRowHeight} + ${theme.spacing(1)})`
              : 0,
        })}
      >
        {lyrics ? <Subtitle /> : <ProjectTracksVisualization />}
      </Box>
    </Box>
  );
};
