import { Box, Fade, useMediaQuery, useTheme } from '@mui/material';
import {
  type CalibrationClick,
  getOutputLatencyFrameCount,
  recordingLatencyCalibrationClickCount,
} from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { toTimingSeconds } from './drawTiming.js';
import { createTimingPlayer, type TimingPlayer } from './timingPlayer.js';
import { type TimingScene } from './timingStory.js';
import { type VoiceLevels } from './voiceLevels.js';

const figurePlaces = ['middle', 'aside'] as const;

const countJudged = (clicks: readonly CalibrationClick[]) =>
  clicks.filter((click) => click !== 'pending').length;

export type TimingPull = {
  value: number;
  perSecond: number;
  onChange: (value: number) => void;
};

export type TimingPictureProps = {
  scene: TimingScene;
  aside: boolean;
  label?: string;
  voices?: VoiceLevels & { laterSeconds: number; listening: boolean };
  pull?: TimingPull;
  figure: ReactNode;
};

export const TimingPicture: FC<TimingPictureProps> = (props) => {
  const { scene, aside, label, voices, pull, figure } = props;
  const { t } = useTranslation();
  const theme = useTheme();
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const clicks = useEngineStore((state) => state.calibrationClicks);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [player, setPlayer] = useState<TimingPlayer>();
  const pulledRef = useRef<{ x: number; value: number }>(undefined);
  const counted = scene === 'run' || scene === 'failed';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }
    const { store, position, opened } = engine;
    const created = createTimingPlayer(canvas, position.read);
    setPlayer(created);
    canvas.addEventListener('contextrestored', created.redraw);
    const unsubscribes = [
      subscribeResizeObserver(canvas, created.redraw),
      store.subscribe((state) => state.calibrationClickIndex, created.play),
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
    const { fontFamily = 'sans-serif' } = theme.typography;
    const sung = scene === 'take';
    player?.show({
      scene,
      aside,
      still,
      voices,
      delaySeconds: Math.max(0, frameCount / engine.opened.sampleRate),
      toNumber: (seconds) =>
        t('pages.project.calibration.milliseconds', {
          value: Math.round(seconds * 1000),
        }),
      texts: {
        fontFamily,
        above: sung
          ? t('pages.project.calibration.lastTake.singer')
          : t('pages.project.calibration.waves.app'),
        below: sung
          ? t('pages.project.calibration.lastTake.you')
          : t('pages.project.calibration.waves.microphone'),
        aboveColor: theme.palette.text.secondary,
        belowColor: theme.palette.primary.main,
        lineColor: theme.palette.divider,
      },
    });
  }, [player, scene, aside, still, voices, frameCount, theme, t]);

  return (
    <Box
      {...(counted
        ? {
            role: 'progressbar',
            'aria-label': t('pages.project.calibration.listening.label'),
            'aria-valuemin': 0,
            'aria-valuemax': recordingLatencyCalibrationClickCount,
            'aria-valuenow': countJudged(clicks),
          }
        : label !== undefined && { role: 'img', 'aria-label': label })}
      onPointerDown={(event) => {
        if (pull) {
          event.currentTarget.setPointerCapture(event.pointerId);
          pulledRef.current = { x: event.clientX, value: pull.value };
        }
      }}
      onPointerMove={(event) => {
        const pulled = pulledRef.current;
        const canvas = canvasRef.current;
        if (pulled && pull && canvas) {
          const seconds = toTimingSeconds(canvas, event.clientX - pulled.x);
          pull.onChange(pulled.value + seconds * pull.perSecond);
        }
      }}
      onLostPointerCapture={() => {
        pulledRef.current = undefined;
      }}
      sx={{
        position: 'relative',
        width: '100%',
        maxHeight: '100%',
        aspectRatio: '8 / 5',
        ...(pull && { cursor: 'ew-resize', touchAction: 'none' }),
      }}
    >
      <Box
        ref={canvasRef}
        component='canvas'
        aria-hidden
        sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      />
      {figurePlaces.map((place) => (
        <Fade
          key={place}
          in={place === 'aside' ? aside : scene === 'ask'}
          timeout={still ? 0 : 260}
          unmountOnExit
        >
          <Box
            sx={{
              position: 'absolute',
              top: '11%',
              height: '78%',
              aspectRatio: '1',
              pointerEvents: 'none',
              ...(place === 'aside'
                ? { right: 0 }
                : { left: '50%', transform: 'translateX(-50%)' }),
            }}
          >
            {figure}
          </Box>
        </Fade>
      ))}
    </Box>
  );
};
