const markDivisionCount = 4;
const targetLabelWidth = 96;
const timePrecision = 0.000_001;
const secondSteps = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600,
] as const;

const getMostLabels = (width: number): number =>
  Math.max(1, Math.floor(width / targetLabelWidth));

export const getLabelStep = (visibleTime: number, width: number): number =>
  secondSteps.find((step) => step * getMostLabels(width) >= visibleTime) ??
  secondSteps[secondSteps.length - 1];

export type TimelineStretch = {
  labelStep: number;
  width: number;
};

const getStretchTime = (stretch: TimelineStretch): number =>
  stretch.labelStep * getMostLabels(stretch.width);

export const getStretchIndex = (
  start: number,
  stretch: TimelineStretch,
): number => Math.max(0, Math.floor(start / getStretchTime(stretch)));

export type TimelineMark = {
  time: number;
  labelled: boolean;
};

export const getTimelineMarks = (
  stretchIndex: number,
  stretch: TimelineStretch,
  duration: number,
): TimelineMark[] => {
  const { labelStep } = stretch;
  const markStep = labelStep / markDivisionCount;
  const stretchTime = getStretchTime(stretch);
  const from = Math.max(0, stretchIndex * stretchTime - labelStep);
  const to = Math.min(duration, (stretchIndex + 2) * stretchTime);
  const first = Math.round(from / markStep);
  const last = Math.floor((to + timePrecision) / markStep);

  return Array.from({ length: Math.max(0, last - first + 1) }, (_, offset) => ({
    time: (first + offset) * markStep,
    labelled: (first + offset) % markDivisionCount === 0,
  }));
};
