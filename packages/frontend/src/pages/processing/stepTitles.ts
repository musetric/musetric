import { type api } from '@musetric/api';
import { type TFunction } from 'i18next';
import { failedSteps } from './queue.js';

export const stepTitles = (
  t: TFunction,
): Record<api.project.ProcessingStepName, string> => ({
  separation: t('pages.project.progress.steps.separation'),
  transcription: t('pages.project.progress.steps.transcription'),
  voiceRange: t('pages.project.progress.steps.voiceRange'),
  rhythm: t('pages.project.progress.steps.rhythm'),
  key: t('pages.project.progress.steps.key'),
  chords: t('pages.project.progress.steps.chords'),
});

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
