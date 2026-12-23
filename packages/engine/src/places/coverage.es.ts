export const leastSungSeconds = 15;

export type SongSpan = {
  start: number;
  end: number;
};

export const joinSpans = (spans: readonly SongSpan[]): SongSpan[] => {
  const joined: SongSpan[] = [];
  for (const span of spans.toSorted(
    (left, right) => left.start - right.start,
  )) {
    const last = joined.at(-1);
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
    } else {
      joined.push({ ...span });
    }
  }
  return joined;
};

export const getCommonSeconds = (left: SongSpan, right: SongSpan): number =>
  Math.max(
    0,
    Math.min(left.end, right.end) - Math.max(left.start, right.start),
  );

export const countSungSeconds = (
  phrases: readonly SongSpan[],
  pieces: readonly SongSpan[],
): number => {
  const covered = joinSpans(pieces);
  return joinSpans(phrases)
    .flatMap((phrase) => covered.map((span) => getCommonSeconds(phrase, span)))
    .reduce((sum, seconds) => sum + seconds, 0);
};
