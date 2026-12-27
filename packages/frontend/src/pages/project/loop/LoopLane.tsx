import { Box } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import { isTryRunning, isTryWriting } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { useQuery } from '@tanstack/react-query';
import {
  type FC,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import {
  formatSongTime,
  useEngineClock,
} from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { usePictureLost } from '../../../engine/usePictureLost.js';
import { oneLineScreen } from '../mix/rowLayout.js';
import { type PieceSpan } from '../piece/pieceModel.js';
import { useSeekDrag } from '../player/useSeekDrag.js';
import { useProjectStore } from '../store.js';
import { keepSystemGesturesOut } from '../systemGestures.js';
import { alignPixel } from '../visualization/visualizationRender.js';
import { drawLane, type Lane, type LaneInk } from './drawLane.js';
import { laneHeight, lowPageLaneHeight } from './loopBarHeight.js';
import { LoopEdges } from './LoopEdges.js';
import { type LoopOverview } from './loopOverview.js';
import { readVoiceBars } from './voiceBars.js';

const toSeconds = (span: PieceSpan): PieceSpan => ({
  from: span.from / engine.opened.sampleRate,
  to: span.to / engine.opened.sampleRate,
});

const seekInside = (position: number) => {
  engine.player.seek(Math.round(position), 'playerProgress');
};

const paintLane = (canvas: HTMLCanvasElement, lane: Omit<Lane, 'font'>) => {
  const context = canvas.getContext('2d');
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!context || !width || !height) {
    return;
  }
  const scale = window.devicePixelRatio;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.setTransform(scale, 0, 0, scale, 0, 0);
  const { fontFamily, fontSize } = getComputedStyle(canvas);
  drawLane(
    { context, width, height },
    { ...lane, font: `500 ${fontSize} ${fontFamily}` },
  );
};

type LaneParts = {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  inside: HTMLElement;
  played: HTMLElement;
  cursor: HTMLElement;
};

const subscribeLane = (
  parts: LaneParts,
  overview: LoopOverview,
  content: Pick<Lane, 'subtitle' | 'peaks' | 'wordless' | 'ink'>,
): (() => void) => {
  const { root, canvas, inside, played, cursor } = parts;

  played.style.willChange = 'transform';

  const renderCursor = () => {
    const span = overview.getPiece();
    const view = overview.getView();
    if (!span) {
      return;
    }
    const width = root.clientWidth;
    const getX = (position: number) =>
      ((position - view.from) / (view.to - view.from)) * width;
    const position = engine.position.read();
    const heard = position >= span.from && position <= span.to;
    const from = getX(span.from);
    const to = getX(span.to);
    const x = getX(position);
    const playedWidth = alignPixel(x - from, window.devicePixelRatio);
    const visibility = heard ? 'visible' : 'hidden';
    inside.style.transform = `translateX(${from}px)`;
    inside.style.width = `${to - from}px`;
    played.style.transform = `translateX(${playedWidth - (to - from)}px)`;
    played.style.visibility = visibility;
    cursor.style.transform = `translateX(${x}px)`;
    cursor.style.visibility = visibility;
  };
  const render = () => {
    const span = overview.getPiece();
    if (span) {
      const piece = toSeconds(span);
      paintLane(canvas, {
        ...content,
        voice: readVoiceBars(piece),
        duration: engine.store.get().duration,
        view: toSeconds(overview.getView()),
        piece,
      });
    }
    renderCursor();
  };
  let frame: number | undefined = undefined;
  const renderSoon = () => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      render();
    });
  };

  render();
  const unsubscribes = [
    () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    },
    engine.project.voiceWave.subscribe(renderSoon),
    engine.store.subscribe((state) => state.judgedVoice, renderSoon),
    overview.subscribe(render),
    subscribeResizeObserver(root, render),
    engine.position.subscribe(renderCursor),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
  };
};

const useLoopEnds = (): Record<'from' | 'to', string> => {
  const from = useEngineStore((state) => state.range?.fromFrame) ?? 0;
  const to = useEngineStore((state) => state.range?.toFrame) ?? 0;
  return useMemo(
    () => ({ from: formatSongTime(from), to: formatSongTime(to) }),
    [from, to],
  );
};

type LaneTintProps = {
  ref: RefObject<HTMLDivElement | null>;
  tone: 'primary' | 'error';
  children?: ReactNode;
};

const LaneTint: FC<LaneTintProps> = (props) => {
  const { ref, tone, children } = props;

  return (
    <Box
      ref={ref}
      sx={(theme) => ({
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        width: '100%',
        overflow: 'hidden',
        bgcolor: alpha(theme.palette[tone].main, 0.2),
        pointerEvents: 'none',
      })}
    >
      {children}
    </Box>
  );
};

export type LoopLaneProps = {
  ref: RefObject<HTMLDivElement | null>;
  overview: LoopOverview | undefined;
  handlesDrawnBack: boolean;
};

export const LoopLane: FC<LoopLaneProps> = (props) => {
  const { ref: rootRef, overview, handlesDrawnBack } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const { palette } = useTheme();
  const ink = useMemo<LaneInk>(
    () => ({
      near: palette.success.main,
      off: palette.warning.main,
      far: palette.error.main,
    }),
    [palette],
  );
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const peaks = useQuery(endpoints.audio.masterWave(projectId, 'lead')).data;
  const trying = useEngineStore(isTryRunning);
  const writing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const textOpen = useProjectStore((state) => state.detailsView === 'text');
  const wordless = textOpen || !subtitle?.length;
  const ends = useLoopEnds();
  const pictureLost = usePictureLost();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const insideRef = useRef<HTMLDivElement>(null);
  const playedRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  useSeekDrag({
    elementRef: rootRef,
    origin: 'playerProgress',
    disabled: !overview || trying,
    model: overview,
  });

  useEffect(() => {
    const root = rootRef.current;
    return root ? keepSystemGesturesOut(root) : undefined;
  }, [rootRef]);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const inside = insideRef.current;
    const played = playedRef.current;
    const cursor = cursorRef.current;
    if (!overview || !root || !canvas || !inside || !played || !cursor) {
      return undefined;
    }
    return subscribeLane({ root, canvas, inside, played, cursor }, overview, {
      subtitle: subtitle ?? [],
      peaks,
      wordless,
      ink,
    });
  }, [rootRef, overview, subtitle, peaks, wordless, ink, pictureLost]);

  const tone = writing ? 'error' : 'primary';

  return (
    <Box
      ref={rootRef}
      role='group'
      aria-label={t('pages.project.loop.lane')}
      sx={{
        position: 'relative',
        height: laneHeight,
        [oneLineScreen]: { height: lowPageLaneHeight },
        overflow: 'hidden',
        borderRadius: 1.5,
        cursor: 'ew-resize',
      }}
    >
      <LaneTint ref={insideRef} tone={tone}>
        <LaneTint ref={playedRef} tone={tone} />
      </LaneTint>
      <Box
        key={String(pictureLost)}
        ref={canvasRef}
        component='canvas'
        sx={(theme) => ({
          ...theme.typography.body2,
          fontSize: 15,
          [oneLineScreen]: { fontSize: 12 },
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
        })}
      />
      <Box
        ref={cursorRef}
        sx={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: 1.5,
          bgcolor: 'common.white',
          pointerEvents: 'none',
        }}
      />
      {overview && (
        <LoopEdges
          model={overview}
          size='lane'
          darkDrawn
          drawnBack={handlesDrawnBack}
          ends={ends}
          onPressInside={seekInside}
        />
      )}
    </Box>
  );
};
