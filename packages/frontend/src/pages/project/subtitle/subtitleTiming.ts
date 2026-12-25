export type SubtitleTimedWord = {
  start: number;
  end: number;
};

export const isSubtitleWordInSpan = (
  word: SubtitleTimedWord,
  from: number,
  to: number,
): boolean => {
  const wordMiddle = (word.start + word.end) / 2;
  const spanMiddle = (from + to) / 2;
  return (
    (wordMiddle >= from && wordMiddle <= to) ||
    (word.start <= spanMiddle && word.end >= spanMiddle)
  );
};

export type SubtitleTimedSegment = {
  start: number;
  end: number;
  words: readonly SubtitleTimedWord[];
};

export type SubtitleSegmentStatus = 'active' | 'future' | 'past';

export const getSubtitleSegmentStartTime = (segment: SubtitleTimedSegment) =>
  segment.words.at(0)?.start ?? segment.start;

export const getSubtitleSegmentEndTime = <Segment extends SubtitleTimedSegment>(
  segment: Segment,
) => {
  const { words } = segment;
  if (words.length > 0) {
    return words[words.length - 1].end;
  }

  return segment.end;
};

export const getSubtitleActiveSegmentIndex = <
  Segment extends SubtitleTimedSegment,
>(
  subtitle: readonly Segment[],
  playbackTime: number,
): number => {
  let startIndex = 0;
  let endIndex = subtitle.length;

  while (startIndex < endIndex) {
    const middleIndex = Math.floor((startIndex + endIndex) / 2);
    const middleSegment = subtitle[middleIndex];

    if (playbackTime < getSubtitleSegmentEndTime(middleSegment)) {
      endIndex = middleIndex;
    } else {
      startIndex = middleIndex + 1;
    }
  }

  return startIndex;
};
