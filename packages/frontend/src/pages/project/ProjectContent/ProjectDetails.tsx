import { Box } from '@mui/material';
import { type FC } from 'react';
import { songDetailsAnchor } from '../noticePlace.js';
import { useProjectStore } from '../store.js';
import { Subtitle } from '../subtitle/Subtitle.js';
import { ProjectTracksVisualization } from './ProjectTracksVisualization.js';

export const ProjectDetails: FC = () => {
  const detailsView = useProjectStore((state) => state.detailsView);

  if (!detailsView) {
    return undefined;
  }

  return (
    <Box
      sx={{
        gridArea: 'details',
        minHeight: 0,
        minWidth: 0,
        anchorName: songDetailsAnchor,
      }}
    >
      {detailsView === 'text' ? <Subtitle /> : <ProjectTracksVisualization />}
    </Box>
  );
};
