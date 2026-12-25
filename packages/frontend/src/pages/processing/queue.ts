import { type api } from '@musetric/api';

export const stepOrder: api.project.ProcessingStepName[] = [
  'separation',
  'transcription',
  'leadPitch',
  'rhythm',
  'key',
  'chords',
];

export type RunningStep = {
  name: api.project.ProcessingStepName;
  step: api.project.ProcessingStep;
};

export const runningStep = (
  projectItem: api.project.Item,
): RunningStep | undefined => {
  for (const name of stepOrder) {
    const step = projectItem.processing.steps[name];
    if (step.status === 'processing') {
      return { name, step };
    }
  }
  return undefined;
};

export type RetryReason = 'resting' | 'offline';

export const getRetryReason = (
  step: api.project.ProcessingStep,
): RetryReason | undefined => {
  const reason = step.waiting?.reason;
  return reason === 'resting' || reason === 'offline' ? reason : undefined;
};

export const songRetryReason = (
  projectItem: api.project.Item,
): RetryReason | undefined =>
  stepOrder
    .map((name) => getRetryReason(projectItem.processing.steps[name]))
    .find((reason) => reason !== undefined);

export const doneCount = (projectItem: api.project.Item): number =>
  stepOrder.filter(
    (name) => projectItem.processing.steps[name].status === 'done',
  ).length;

export const failedSteps = (
  projectItem: api.project.Item,
): api.project.ProcessingStepName[] =>
  stepOrder.filter(
    (name) => projectItem.processing.steps[name].status === 'failed',
  );

const hasNextStep = (projectItem: api.project.Item): boolean => {
  const { steps } = projectItem.processing;
  return (
    steps.separation.status !== 'failed' &&
    stepOrder.some((name) => steps[name].status === 'pending')
  );
};

export type SongState = 'running' | 'waiting' | 'paused' | 'failed' | 'done';

export const songState = (projectItem: api.project.Item): SongState => {
  if (projectItem.processing.done) {
    return 'done';
  }
  const running = runningStep(projectItem) !== undefined;
  if (!running && !hasNextStep(projectItem)) {
    return 'failed';
  }
  if (projectItem.paused) {
    return 'paused';
  }
  return running ? 'running' : 'waiting';
};

const byPosition = (left: api.project.Item, right: api.project.Item): number =>
  left.position - right.position;

const inStates = (
  projects: api.project.Item[],
  states: SongState[],
): api.project.Item[] =>
  projects.filter((item) => states.includes(songState(item))).sort(byPosition);

export const queued = (projects: api.project.Item[]): api.project.Item[] =>
  inStates(projects, ['running', 'waiting', 'paused']);

export const inOrder = (
  projects: api.project.Item[],
  projectIds: number[],
): api.project.Item[] => {
  const placeOf = (item: api.project.Item) => {
    const place = projectIds.indexOf(item.id);
    return place < 0 ? projectIds.length : place;
  };
  return projects.toSorted((left, right) => placeOf(left) - placeOf(right));
};

export const failed = (projects: api.project.Item[]): api.project.Item[] =>
  inStates(projects, ['failed']);

export const finished = (projects: api.project.Item[]): api.project.Item[] =>
  inStates(projects, ['done']);
