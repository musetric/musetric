import { Typography } from '@mui/material';
import { type api } from '@musetric/api';
import { type TFunction } from 'i18next';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatBytesToUnit,
  formatBytesWithUnit,
} from '../../../../common/formatBytes.js';
import { getPhaseShare } from './phaseProgress.js';

const getPhaseTranslations = (
  t: TFunction,
): Record<api.project.ProcessingPhase, string> => ({
  preparing: t('pages.project.progress.phase.preparing'),
  decoding: t('pages.project.progress.phase.decoding'),
  loading: t('pages.project.progress.phase.loading'),
  building: t('pages.project.progress.phase.building'),
  running: t('pages.project.progress.phase.running'),
  saving: t('pages.project.progress.phase.saving'),
});

const getWaitingTranslations = (
  t: TFunction,
): Record<api.project.ProcessingWaitingReason, string> => ({
  absent: t('pages.project.progress.waiting.absent'),
  lost: t('pages.project.progress.waiting.lost'),
  resting: t('pages.project.progress.waiting.resting'),
  offline: t('pages.project.progress.waiting.offline'),
});

const getPhaseLabel = (
  step: api.project.ProcessingStep,
  t: TFunction,
): string | undefined => {
  const { phase } = step;
  if (phase === undefined) {
    return undefined;
  }
  if (phase === 'running' && step.pass === 'repair') {
    return t('pages.project.progress.phase.repairing');
  }
  return getPhaseTranslations(t)[phase];
};

const getCountLabel = (
  step: api.project.ProcessingStep,
  t: TFunction,
): string | undefined => {
  const { unit, unitCount, waiting } = step;
  const share = getPhaseShare(step);
  if (share !== undefined) {
    return `${(share * 100).toFixed(0)}%`;
  }
  if (step.phase === 'running' && unit !== undefined && unitCount) {
    return `${unit.toFixed(0)} / ${unitCount.toFixed(0)}`;
  }
  if (waiting?.download?.total !== undefined) {
    const { downloaded, total } = waiting.download;
    return `${formatBytesToUnit(downloaded, total)} / ${formatBytesWithUnit(total, t)}`;
  }
  if (waiting?.limit !== undefined) {
    return `${waiting.attempt.toFixed(0)} / ${waiting.limit.toFixed(0)}`;
  }
  return undefined;
};

export type FlowStepStatusProps = {
  step: api.project.ProcessingStep;
};
export const FlowStepStatus: FC<FlowStepStatusProps> = (props) => {
  const { step } = props;
  const { t } = useTranslation();

  const { waiting } = step;
  const phaseLabel = getPhaseLabel(step, t);
  const waitingLabel =
    waiting === undefined
      ? undefined
      : getWaitingTranslations(t)[waiting.reason];
  const label = phaseLabel ?? waitingLabel;
  if (label === undefined) {
    return;
  }
  const count = getCountLabel(step, t);

  return (
    <Typography
      variant='caption'
      color={waitingLabel === undefined ? 'textSecondary' : 'warning'}
    >
      {count === undefined ? label : `${label} · ${count}`}
    </Typography>
  );
};
