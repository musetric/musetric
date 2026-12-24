export type PitchSpan = {
  low: number;
  high: number;
};

export const getSpanSize = (span: PitchSpan): number => span.high - span.low;

export const getSpanMiddle = (span: PitchSpan): number =>
  (span.low + span.high) / 2;

export const toPitchSpan = (middle: number, size: number): PitchSpan => ({
  low: middle - size / 2,
  high: middle + size / 2,
});

export type SongStretch = {
  from: number;
  to: number;
};

export type PitchMove = {
  startsAt: number;
  seconds: number;
  center: number;
  size: number;
};

export type PitchCourse = {
  center: number;
  size: number;
  moves: PitchMove[];
};

export const toStillCourse = (span: PitchSpan): PitchCourse => ({
  center: getSpanMiddle(span),
  size: getSpanSize(span),
  moves: [],
});

export const readPitchCourse = (
  course: PitchCourse,
  seconds: number,
): PitchSpan => {
  let { center, size } = course;
  for (const move of course.moves) {
    const progress = (seconds - move.startsAt) / move.seconds;
    if (progress <= 0) {
      continue;
    }
    const done = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, progress));
    center += move.center * done;
    size += move.size * done;
  }
  return toPitchSpan(center, size);
};
