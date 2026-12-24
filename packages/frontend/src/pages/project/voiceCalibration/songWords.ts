import { type api } from '@musetric/api';
import { type SongWord } from '@musetric/engine';

export const getSongWords = (
  subtitle: readonly api.subtitle.Segment[],
): SongWord[] =>
  subtitle.flatMap(({ words }) =>
    words.map((word, index) => ({
      start: word.start,
      end: word.end,
      endsLine: index === words.length - 1,
    })),
  );
