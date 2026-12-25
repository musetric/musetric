import { Box } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { isTryWriting } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { useQuery } from '@tanstack/react-query';
import {
  type FC,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { formatDuration } from '../../../common/formatDuration.js';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type PieceSpan } from '../piece/pieceModel.js';
import { useSeekDrag } from '../player/useSeekDrag.js';
import { keepSystemGesturesOut } from '../systemGestures.js';
import { alignPixel } from '../visualization/visualizationRender.js';
import { drawLane, type Lane } from './drawLane.js';
import { LoopEdges } from './LoopEdges.js';
import { loopView } from './loopView.js';
import {
  createZoomedLoopPiece,
  type ZoomedLoopPiece,
} from './zoomedLoopPiece.js';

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
  piece: ZoomedLoopPiece,
  content: Pick<Lane, 'subtitle' | 'peaks'>,
): (() => void) => {
  const { root, canvas, inside, played, cursor } = parts;

  played.style.willChange = 'transform';

  const renderCursor = () => {
    const span = piece.getPiece();
    const view = piece.getView();
    if (!span) {
      return;
    }
    const width = root.clientWidth;
    const getX = (position: number) =>
      ((position - view.from) / (view.to - view.from)) * width;
    const position = loopView.getCursorFrame(engine.position.read());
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
    const span = piece.getPiece();
    if (span) {
      paintLane(canvas, {
        ...content,
        duration: engine.store.get().duration,
        view: toSeconds(piece.getView()),
        piece: toSeconds(span),
      });
    }
    renderCursor();
  };

  render();
  const unsubscribes = [
    piece.subscribe(render),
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
  const { sampleRate } = engine.opened;
  return useMemo(
    () => ({
      from: formatDuration(from / sampleRate),
      to: formatDuration(to / sampleRate),
    }),
    [from, to, sampleRate],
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

export const LoopLane: FC = () => {
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const peaks = useQuery(endpoints.audio.masterWave(projectId, 'lead')).data;
  const singing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const ends = useLoopEnds();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const insideRef = useRef<HTMLDivElement>(null);
  const playedRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [piece, setPiece] = useState<ZoomedLoopPiece>();
  useSeekDrag({
    elementRef: rootRef,
    origin: 'playerProgress',
    disabled: !piece,
    model: piece,
  });

  useEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return undefined;
    }
    const opened = createZoomedLoopPiece(root, true);
    setPiece(opened);
    const letGesturesIn = keepSystemGesturesOut(root);
    return () => {
      opened.dispose();
      letGesturesIn();
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const inside = insideRef.current;
    const played = playedRef.current;
    const cursor = cursorRef.current;
    if (!piece || !root || !canvas || !inside || !played || !cursor) {
      return undefined;
    }
    return subscribeLane({ root, canvas, inside, played, cursor }, piece, {
      subtitle: subtitle ?? [],
      peaks,
    });
  }, [piece, subtitle, peaks]);

  const tone = singing ? 'error' : 'primary';

  return (
    <Box
      ref={rootRef}
      role='group'
      aria-label={t('pages.project.loop.lane')}
      sx={{
        position: 'relative',
        height: 26,
        overflow: 'hidden',
        borderRadius: 1.5,
        bgcolor: 'background.default',
        cursor: 'ew-resize',
      }}
    >
      <LaneTint ref={insideRef} tone={tone}>
        <LaneTint ref={playedRef} tone={tone} />
      </LaneTint>
      <Box
        ref={canvasRef}
        component='canvas'
        sx={(theme) => ({
          ...theme.typography.body2,
          fontSize: { xs: 11.5, md: 13 },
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
      {piece && (
        <LoopEdges
          model={piece}
          size='lane'
          ends={ends}
          onPressInside={seekInside}
        />
      )}
    </Box>
  );
};
