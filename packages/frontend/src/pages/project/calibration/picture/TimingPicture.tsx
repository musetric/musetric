import {
  Box,
  Fade,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  type CalibrationClick,
  recordingLatencyCalibrationClickCount,
} from '@musetric/engine';
import { createPointerDrag } from '@musetric/interaction';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import {
  type FC,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { type HandleScale, holdHandle } from '../handleScale.js';
import { getSecondsPerPixel, namesWidth, timingBox } from './drawTiming.js';
import {
  createTimingPlayer,
  type NumberFlight,
  type TimingPlayer,
} from './timingPlayer.js';
import { type TimingScene } from './timingStory.js';

const namesPlace = `${(timingBox.axis / timingBox.height) * 100}%`;
const pictureHeight = `calc((100cqw - ${namesWidth}px) * ${timingBox.height / timingBox.width})`;

const countJudged = (clicks: readonly CalibrationClick[]) =>
  clicks.filter((click) => click !== 'pending').length;

export type TimingPull = {
  scale: HandleScale;
  value: number;
  onTurn: (value: number) => void;
};

export type TimingPictureProps = {
  scene: TimingScene;
  delaySeconds: number;
  gapSeconds: number;
  sure: boolean;
  met: boolean;
  held: boolean;
  label?: string;
  pull?: TimingPull;
  onHold: (held: boolean) => void;
  onFlight: (flight: NumberFlight, canvas: HTMLCanvasElement) => void;
  waits: boolean;
  figure: ReactNode;
};

export const TimingPicture: FC<TimingPictureProps> = (props) => {
  const { scene, delaySeconds, gapSeconds, sure, met, held } = props;
  const { label, pull, onHold, onFlight, waits, figure } = props;
  const { t } = useTranslation();
  const theme = useTheme();
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  const clicks = useEngineStore((state) => state.calibrationClicks);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pictureRef = useRef<HTMLDivElement>(null);
  const [player, setPlayer] = useState<TimingPlayer>();

  const fly = useEffectEvent(onFlight);
  const readHandled = useEffectEvent(
    () => pull && { value: pull.value, mark: pull.scale.mark?.value },
  );
  const turn = useEffectEvent((next: number) => {
    pull?.onTurn(next);
  });
  const press = useEffectEvent(
    (event: PointerEvent, wave: HTMLCanvasElement) => {
      if (!pull) {
        return undefined;
      }
      onHold(true);
      const session = holdHandle(event, pull.scale, {
        unitsPerPixel: -1000 * getSecondsPerPixel(wave),
        readHandled,
        onTurn: turn,
      });
      const letGo = () => {
        onHold(false);
      };
      return { move: session.move, end: letGo, cancel: letGo };
    },
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }
    const { store, opened } = engine;
    const created = createTimingPlayer({
      canvas,
      onFlight: (flight) => {
        fly(flight, canvas);
      },
    });
    setPlayer(created);
    canvas.addEventListener('contextrestored', created.redraw);
    const unsubscribes = [
      subscribeResizeObserver(canvas, created.redraw),
      store.subscribe((state) => state.calibrationClickIndex, created.play),
      store.subscribe((state) => state.clickRound?.beganAtMs, created.sound),
      store.subscribe(
        (state) => state.calibrationHeard,
        (heard) => {
          created.hear({
            clicks: store.get().calibrationClicks,
            heardSeconds: heard.map(
              (frames) => frames && frames / opened.sampleRate,
            ),
          });
        },
      ),
    ];
    return () => {
      created.close();
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, []);

  useEffect(() => {
    const picture = pictureRef.current;
    const canvas = canvasRef.current;
    if (!picture || !canvas) {
      return undefined;
    }
    return createPointerDrag(picture, (event) => press(event, canvas)).dispose;
  }, []);

  useEffect(() => {
    const { fontFamily = 'sans-serif' } = theme.typography;
    player?.show({
      scene,
      still,
      delaySeconds,
      gapSeconds,
      sure,
      held,
      toNumber: (seconds) =>
        t('pages.project.calibration.milliseconds', {
          value: Math.round(seconds * 1000),
        }),
      texts: { fontFamily, lineColor: theme.palette.divider },
    });
  }, [player, scene, still, delaySeconds, gapSeconds, sure, held, theme, t]);

  return (
    <Box
      ref={pictureRef}
      {...(scene === 'run'
        ? {
            role: 'progressbar',
            'aria-label': t('pages.project.calibration.listening.label'),
            'aria-valuemin': 0,
            'aria-valuemax': recordingLatencyCalibrationClickCount,
            'aria-valuenow': countJudged(clicks),
          }
        : label !== undefined && { role: 'img', 'aria-label': label })}
      sx={{
        containerType: 'inline-size',
        cursor: pull ? 'ew-resize' : undefined,
      }}
    >
      <Box sx={{ position: 'relative', height: pictureHeight }}>
        <Box
          ref={canvasRef}
          component='canvas'
          aria-hidden
          sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        />
        <Fade in={waits} timeout={still ? 0 : 260} unmountOnExit>
          <Box
            sx={{
              position: 'absolute',
              left: `calc((100% - ${namesWidth}px) / 2)`,
              top: '61%',
              height: '39%',
              transform: 'translateX(-50%)',
              pointerEvents: 'none',
            }}
          >
            {figure}
          </Box>
        </Fade>
        <Stack
          aria-hidden
          sx={{
            position: 'absolute',
            right: 0,
            top: namesPlace,
            transform: 'translateY(-50%)',
            gap: 2,
            alignItems: 'flex-end',
            pointerEvents: 'none',
            opacity: met ? 0 : 1,
            transition: theme.transitions.create('opacity', {
              duration: still ? 0 : 350,
            }),
          }}
        >
          <Typography
            noWrap
            sx={{ fontSize: 12, lineHeight: '16px', color: 'text.secondary' }}
          >
            {t('pages.project.calibration.waves.app')}
          </Typography>
          <Typography
            noWrap
            sx={{ fontSize: 12, lineHeight: '16px', color: 'primary.main' }}
          >
            {t('pages.project.calibration.waves.microphone')}
          </Typography>
        </Stack>
      </Box>
    </Box>
  );
};
