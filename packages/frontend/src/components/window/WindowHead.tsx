import { Stack, Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { WindowCross } from './WindowCross.js';

export type WindowHeadProps = {
  title: string;
  caption?: string;
  action?: ReactNode;
  onClose: () => void;
};

export const WindowHead: FC<WindowHeadProps> = (props) => {
  const { title, caption, action, onClose } = props;

  return (
    <Stack
      direction='row'
      sx={{ flexShrink: 0, alignItems: 'center', gap: 1, pt: 1, pr: 1, pl: 4 }}
    >
      <Stack
        direction='row'
        sx={{
          flexGrow: 1,
          flexWrap: 'wrap',
          alignItems: 'baseline',
          columnGap: 2,
        }}
      >
        <Typography component='h2' sx={{ fontSize: 15, fontWeight: 700 }}>
          {title}
        </Typography>
        {caption !== undefined && (
          <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
            {caption}
          </Typography>
        )}
      </Stack>
      {action}
      <WindowCross onClose={onClose} />
    </Stack>
  );
};
