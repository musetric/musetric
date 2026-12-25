import { type api } from '@musetric/api';
import { type TFunction } from 'i18next';
import {
  doneCount,
  failedSteps,
  runningStep,
  songRetryReason,
  stepOrder,
} from './queue.js';

export const stepTitles = (
  t: TFunction,
): Record<api.project.ProcessingStepName, string> => ({
  separation: t('pages.project.progress.steps.separation'),
  transcription: t('pages.project.progress.steps.transcription'),
  leadPitch: t('pages.project.progress.steps.leadPitch'),
  rhythm: t('pages.project.progress.steps.rhythm'),
  key: t('pages.project.progress.steps.key'),
  chords: t('pages.project.progress.steps.chords'),
});

export const progressTitle = (
  t: TFunction,
  projectItem: api.project.Item,
): string => {
  const running = runningStep(projectItem);
  if (running) {
    return stepTitles(t)[running.name];
  }
  const waiting = songRetryReason(projectItem);
  if (waiting === 'offline') {
    return t('pages.project.progress.waiting.offline');
  }
  if (waiting === 'resting') {
    return t('pages.project.progress.waiting.resting');
  }
  return t('pages.processing.steps', {
    done: doneCount(projectItem),
    total: stepOrder.length,
  });
};

export const failedTitle = (
  t: TFunction,
  projectItem: api.project.Item,
): string | undefined => {
  const names = failedSteps(projectItem);
  if (names.length === 0) {
    return undefined;
  }
  return t('pages.processing.stepsFailed', {
    count: names.length,
    step: stepTitles(t)[names[0]],
  });
};
