import { Stack } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { safeAreaPadding } from '../../app/theme/safeArea.js';
import { getPageBackground } from './pageBackground.js';
import { blockGap, groupGap, pageEdge } from './pageDistances.js';

export type ProjectLayoutProps = {
  children: ReactNode;
  heading?: ReactNode;
  framed?: boolean;
};
export const ProjectLayout: FC<ProjectLayoutProps> = (props) => {
  const { children, heading, framed } = props;

  return (
    <Stack
      sx={[
        {
          height: '100dvh',
          position: 'relative',
          overflow: 'clip',
          gap: blockGap,
        },
        (theme) => ({
          ...safeAreaPadding(theme, pageEdge),
          bgcolor: framed ? getPageBackground(theme) : undefined,
        }),
      ]}
    >
      {heading && (
        <Stack
          direction='row'
          sx={{ gap: groupGap, alignItems: 'center', position: 'relative' }}
        >
          {heading}
        </Stack>
      )}
      {children}
    </Stack>
  );
};
