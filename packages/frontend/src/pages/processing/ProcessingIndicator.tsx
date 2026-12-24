import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded';
import PendingIcon from '@mui/icons-material/HourglassEmpty';
import PauseIcon from '@mui/icons-material/Pause';
import { Button } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../api/index.js';
import { routes } from '../../app/router/routes.js';
import { failed, queued, runningStep } from './queue.js';
import { stepTitles } from './stepTitles.js';

export const ProcessingIndicator: FC = () => {
  const { t } = useTranslation();
  const processing = useQuery(endpoints.processing.get());
  const projectList = useQuery(endpoints.project.list());
  const projects = projectList.data ?? [];
  const waiting = queued(projects);
  const failedCount = failed(projects).length;
  const running = waiting.map(runningStep).find((step) => step !== undefined);
  const paused = processing.data?.paused ?? false;

  if (!paused && waiting.length === 0 && failedCount === 0) {
    return undefined;
  }

  const onlyFailed = !paused && waiting.length === 0;

  const label = (): string => {
    if (paused) {
      return t('pages.processing.indicator.paused');
    }
    if (running) {
      return stepTitles(t)[running.name];
    }
    if (onlyFailed) {
      return t('pages.processing.indicator.failed', { count: failedCount });
    }
    return t('pages.processing.indicator.idle', { count: waiting.length });
  };

  const icon = () => {
    if (paused) {
      return <PauseIcon />;
    }
    return onlyFailed ? <ErrorOutlineRoundedIcon /> : <PendingIcon />;
  };

  return (
    <Button
      component={routes.processing.Link}
      nativeButton={false}
      variant='text'
      color={onlyFailed ? 'error' : 'default'}
      startIcon={icon()}
    >
      {label()}
    </Button>
  );
};
