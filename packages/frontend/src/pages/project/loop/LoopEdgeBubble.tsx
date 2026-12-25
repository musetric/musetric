import { Typography } from '@mui/material';
import { type api } from '@musetric/api';
import { type EngineRange } from '@musetric/engine';
import { type FC, useLayoutEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { useProjectStore } from '../store.js';
import { getSubtitleLoopEdges } from '../subtitle/subtitleLoopBands.js';
import { type LoopOverview } from './loopOverview.js';
import { formatLoopTime, getWord } from './loopRange.js';

const getEdgeWord = (
  subtitle: readonly api.subtitle.Segment[],
  range: EngineRange,
  edge: PieceEdge,
): string => {
  const words = getSubtitleLoopEdges(subtitle, range, engine.opened.sampleRate);
  return words
    ? getWord(subtitle, edge === 'from' ? words.first : words.last).text.trim()
    : '';
};

export type LoopEdgeBubbleProps = {
  overview: LoopOverview;
  edge: PieceEdge;
  subtitle: readonly api.subtitle.Segment[];
};

export const LoopEdgeBubble: FC<LoopEdgeBubbleProps> = (props) => {
  const { overview, edge, subtitle } = props;
  const ref = useRef<HTMLSpanElement>(null);
  const range = useEngineStore((state) => state.range);
  const textOpen = useProjectStore((state) => state.detailsView === 'text');

  useLayoutEffect(() => {
    const place = () => {
      const bubble = ref.current;
      const lane = bubble?.parentElement;
      const piece = overview.getPiece();
      if (!bubble || !lane || !piece) {
        return;
      }
      const view = overview.getView();
      const share = (piece[edge] - view.from) / (view.to - view.from);
      const left = share * lane.clientWidth - bubble.offsetWidth / 2;
      const most = lane.clientWidth - bubble.offsetWidth;
      bubble.style.transform = `translateX(${Math.min(most, Math.max(0, left))}px)`;
    };
    place();
    return overview.subscribe(place);
  }, [overview, edge, range]);

  if (!range) {
    return undefined;
  }
  const frame = edge === 'from' ? range.fromFrame : range.toFrame;

  return (
    <Typography
      ref={ref}
      component='span'
      sx={{
        position: 'absolute',
        left: 0,
        bottom: 'calc(100% + 24px)',
        zIndex: 3,
        display: 'flex',
        alignItems: 'baseline',
        gap: 1.25,
        px: 1.75,
        py: 0.75,
        borderRadius: 2.5,
        bgcolor: 'primary.main',
        color: 'common.black',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        fontSize: 20,
        fontWeight: 600,
        lineHeight: '26px',
      }}
    >
      {textOpen ? '' : getEdgeWord(subtitle, range, edge)}
      <Typography
        component='span'
        sx={{
          fontSize: 15,
          fontWeight: 500,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {formatLoopTime(frame / engine.opened.sampleRate)}
      </Typography>
    </Typography>
  );
};
