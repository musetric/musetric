import { ButtonBase } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { type api } from '@musetric/api';
import { type FC, Fragment, useRef } from 'react';
import { lowFrame } from '../calibration/frameSizes.js';
import { type SubtitleCursor } from '../subtitle/subtitleCursor.js';
import { SubtitleWord } from '../subtitle/SubtitleWord.js';
import {
  getPastWordColor,
  useSubtitleSegmentStatus,
} from '../subtitle/useSubtitleSegmentStatus.js';

export type PieceLineProps = {
  index: number;
  segment: api.subtitle.Segment;
  cursor: SubtitleCursor;
  chosen: boolean;
  onChoose?: (seconds: number) => void;
};

export const PieceLine: FC<PieceLineProps> = (props) => {
  const { index, segment, cursor, chosen, onChoose } = props;
  const { words } = segment;
  const ref = useRef<HTMLButtonElement>(null);
  useSubtitleSegmentStatus(ref, index, segment, cursor);

  return (
    <ButtonBase
      ref={ref}
      disableRipple
      disabled={!onChoose}
      aria-current={chosen}
      data-subtitle-segment-status={cursor.getSegmentStatus(index)}
      onClick={() => {
        onChoose?.(words[0].start);
      }}
      sx={(theme) => ({
        display: 'block',
        width: '100%',
        px: 2,
        py: 1.5,
        textAlign: 'center',
        fontSize: { xs: 17, md: 19 },
        fontWeight: 700,
        lineHeight: 1.32,
        color: chosen ? 'text.primary' : 'text.disabled',
        bgcolor: chosen ? alpha(theme.palette.primary.main, 0.16) : undefined,
        '&[data-subtitle-segment-status="past"]': {
          color: getPastWordColor(theme),
        },
        [lowFrame]: { fontSize: 'clamp(14px, 2.5cqw, 17px)' },
      })}
    >
      {words.map((word, wordIndex) => (
        <Fragment key={wordIndex}>
          {wordIndex > 0 && ' '}
          <SubtitleWord word={word} index={wordIndex} />
        </Fragment>
      ))}
    </ButtonBase>
  );
};
