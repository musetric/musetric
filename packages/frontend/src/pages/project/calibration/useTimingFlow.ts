import {
  type CalibrationErrorCode,
  getHeardLatencyFrameCount,
  getOutputLatencyFrameCount,
} from '@musetric/engine';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationPrompt, getAskedTake } from '../store.js';
import { useTakeSong } from '../takeSong.js';
import { type FrameActions } from './FrameButtons.js';
import { arrivalSeconds } from './picture/timingPlayer.js';
import { type TimingScene } from './picture/timingStory.js';
import { useBrokenCalibration } from './useBrokenCalibration.js';
import { useCalibrationLeaving } from './useCalibrationOrder.js';
import { type SungTakeState, useSungTake } from './useSungTake.js';

export const mostDelayMs = 600;
const playLeadSeconds = 0.12;

const toMs = (frameCount: number) =>
  Math.round((frameCount / engine.opened.sampleRate) * 1000);

export type TimingDelay = {
  valueMs: number;
  heard?: {
    delayMs: number;
    gapSeconds: number;
    delaySeconds: number;
    sure: boolean;
    met: boolean;
  };
};

const useTimingDelay = (): TimingDelay => {
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const heardFrameCount = useEngineStore(getHeardLatencyFrameCount);
  const sure = useEngineStore((state) => state.heardClick?.sure ?? false);
  const { sampleRate } = engine.opened;
  return {
    valueMs: toMs(frameCount),
    heard:
      heardFrameCount === undefined
        ? undefined
        : {
            delayMs: toMs(heardFrameCount),
            gapSeconds: (heardFrameCount - frameCount) / sampleRate,
            delaySeconds: heardFrameCount / sampleRate,
            sure,
            met: sure && heardFrameCount === frameCount,
          },
  };
};

type TimingStand = {
  running: boolean;
  broken: boolean;
  laid: boolean;
  delay: TimingDelay;
};

const useTimingStand = (asked: boolean): TimingStand => {
  const calibrating = useEngineStore((state) => state.calibrating);
  const running = calibrating || asked;
  const broken = useBrokenCalibration('timing') && !running;
  const known = useTimingDelay();
  const delay = broken ? { valueMs: 0 } : known;
  const laid = !running && delay.heard !== undefined;
  return { running, broken, laid, delay };
};

type Turns = {
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  begin: () => () => boolean;
  leave: () => void;
};

const createTurns = (): Turns => {
  let isOpen = false;
  let last = 0;
  return {
    open: () => {
      isOpen = true;
    },
    close: () => {
      isOpen = false;
    },
    isOpen: () => isOpen,
    begin: () => {
      last += 1;
      const own = last;
      return () => !isOpen || last !== own;
    },
    leave: () => {
      last += 1;
    },
  };
};

const getScene = (running: boolean, laid: boolean): TimingScene => {
  if (running) {
    return 'run';
  }
  return laid ? 'laid' : 'ask';
};

export type TimingFlow = {
  scene: TimingScene;
  broken: boolean;
  delay: TimingDelay;
  error?: CalibrationErrorCode;
  hand: boolean;
  arriving: boolean;
  sungTake?: SungTakeState;
  playing: boolean;
  actions: FrameActions;
  play: () => void;
  held: boolean;
  hold: (held: boolean) => void;
  turn: (valueMs: number) => void;
  arrive: () => void;
};

export const useTimingFlow = (
  prompt: CalibrationPrompt,
  onClose: () => void,
): TimingFlow => {
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const song = useTakeSong(projectId);
  const leaving = useCalibrationLeaving('timing', prompt);
  const calibrationError = useEngineStore((state) => state.calibrationError);
  const sounding = useEngineStore((state) => state.clickRound !== undefined);
  const [asked, setAsked] = useState(false);
  const [measured, setMeasured] = useState(false);
  const [arriving, setArriving] = useState(false);
  const [hand, setHand] = useState(false);
  const [held, setHeld] = useState(false);
  const turnedRef = useRef(false);
  const [turns] = useState(createTurns);
  const { running, broken, laid, delay } = useTimingStand(asked);

  useEffect(() => {
    turns.open();
    const { calibration } = engine;
    const hush = () => {
      if (document.hidden) {
        calibration.stopClicks();
      }
    };
    document.addEventListener('visibilitychange', hush);
    return () => {
      turns.close();
      document.removeEventListener('visibilitychange', hush);
      calibration.stop();
      calibration.stopClicks();
    };
  }, [turns]);

  const waiting =
    getAskedTake(prompt) !== undefined && !running && delay.heard === undefined;
  useEffect(
    () => (waiting ? engine.calibration.watchDelay() : undefined),
    [waiting],
  );

  const finish = () => {
    if (engine.store.get().latencySource === 'estimated') {
      engine.calibration.skip();
    }
    onClose();
    leaving.leave(song);
  };
  const sung = useSungTake(projectId, () => {
    if (turns.isOpen()) {
      finish();
    }
  });
  const shownTake = prompt === 'take' && measured && laid ? sung : undefined;

  const measure = () => {
    const isLeft = turns.begin();
    setAsked(true);
    setHand(false);
    setMeasured(false);
    setArriving(false);
    void engine.microphoneAccess.use().then(async (allowed) => {
      if (isLeft()) {
        return;
      }
      if (!allowed) {
        onClose();
        return;
      }
      const calibrated = await engine.calibration.calibrate();
      if (isLeft()) {
        return;
      }
      const { heardClick } = engine.store.get();
      const arrives = heardClick?.recorded === true;
      setAsked(false);
      setMeasured(calibrated);
      setArriving(arrives);
      if (arrives) {
        engine.calibration.playClicks(arrivalSeconds);
      }
    });
  };
  const stop = () => {
    turns.leave();
    engine.calibration.stop();
    setAsked(false);
  };

  const getActions = (): FrameActions => {
    if (running) {
      return {
        step: {
          label: t('pages.project.calibration.stop'),
          stops: true,
          onClick: stop,
        },
      };
    }
    if (shownTake && shownTake.state !== 'same') {
      const { moving, move } = shownTake;
      return {
        step: {
          label: t('pages.project.calibration.take.move'),
          onClick: move,
        },
        aside: {
          label: t('pages.project.calibration.take.leave'),
          onClick: finish,
        },
        busy: moving,
      };
    }
    const told = laid && (hand || delay.heard?.sure === true);
    const ready = told && (hand || calibrationError === undefined);
    const calibrate = {
      label:
        laid || broken || calibrationError !== undefined
          ? t('pages.project.calibration.again')
          : t('pages.project.calibration.calibrate'),
      onClick: measure,
    };
    return ready
      ? { step: { label: leaving.label, onClick: finish }, aside: calibrate }
      : {
          step: calibrate,
          aside: { label: leaving.skipLabel, onClick: finish },
        };
  };

  return {
    scene: getScene(running, laid),
    broken,
    delay,
    error: running || hand ? undefined : calibrationError,
    hand,
    arriving: arriving && laid && delay.heard?.sure === true,
    sungTake: shownTake?.state,
    playing: running || sounding,
    held,
    actions: getActions(),
    play: () => {
      if (running) {
        stop();
      } else if (sounding) {
        engine.calibration.stopClicks();
      } else {
        if (broken) {
          setHand(false);
          setMeasured(false);
        }
        engine.calibration.playClicks(playLeadSeconds);
      }
    },
    hold: (next) => {
      setHeld(next);
      if (!next && turnedRef.current) {
        engine.calibration.playClicks(playLeadSeconds);
      }
      turnedRef.current = false;
    },
    turn: (valueMs) => {
      turnedRef.current = true;
      setHand(true);
      engine.calibration.setOutputLatencyMs(valueMs);
    },
    arrive: () => {
      setArriving(false);
    },
  };
};
