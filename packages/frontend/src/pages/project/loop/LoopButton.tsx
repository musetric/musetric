import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import RepeatRoundedIcon from '@mui/icons-material/RepeatRounded';
import { Box, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { enterLoop, isLoopAvailable, leaveLoop } from './loopActions.js';
import { LoopQuestion } from './LoopQuestion.js';

export const LoopButton: FC = () => {
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const looping = useEngineStore((state) => state.range !== undefined);
  const available = useEngineStore(isLoopAvailable);
  const [anchorEl, setAnchorEl] = useState<Element | null>();
  const label = looping
    ? t('pages.project.loop.close')
    : t('pages.project.loop.enter');
  const Icon = looping ? CloseRoundedIcon : RepeatRoundedIcon;

  return (
    <>
      <Tooltip title={label} disableInteractive>
        <Box ref={setAnchorEl}>
          <IconButton
            size='small'
            color='inherit'
            disabled={!looping && !available}
            aria-label={label}
            onClick={() => {
              if (looping) {
                void leaveLoop();
              } else {
                enterLoop(subtitleQuery.data ?? []);
              }
            }}
            sx={(theme) => ({
              borderRadius: 2,
              px: 2,
              py: 1,
              minWidth: 64,
              ...(looping && {
                color: 'error.light',
                boxShadow: `inset 0 0 0 1px ${alpha(theme.palette.error.main, 0.6)}`,
                '&, &:hover': {
                  bgcolor: alpha(theme.palette.error.main, 0.2),
                },
              }),
            })}
          >
            <Stack sx={{ alignItems: 'center', gap: 0.5 }}>
              <Icon fontSize='small' />
              <Typography variant='caption' noWrap sx={{ lineHeight: 1 }}>
                {t('pages.project.loop.caption')}
              </Typography>
            </Stack>
          </IconButton>
        </Box>
      </Tooltip>
      <LoopQuestion anchorEl={anchorEl} />
    </>
  );
};
