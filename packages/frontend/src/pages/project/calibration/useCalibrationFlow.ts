import { type CalibrationErrorCode } from '@musetric/engine';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  type CalibrationPrompt,
  getAskedTake,
  useProjectStore,
} from '../store.js';
import { useTakeSong } from '../takeSong.js';
import { type CalibrationAction } from './CalibrationFrame.js';
import { goOnFromTiming } from './takeActions.js';
import { type SungTakeState, useSungTake } from './useSungTake.js';
import { useTimingBack } from './useTimingBack.js';

export type CalibrationFailure =
  'noisy' | 'quiet' | 'unsteady' | 'silent' | 'failed';

const getFailure = (
  error: CalibrationErrorCode | undefined,
): CalibrationFailure =>
  error === 'noisy' ||
  error === 'quiet' ||
  error === 'unsteady' ||
  error === 'silent'
    ? error
    : 'failed';

export type CalibrationPhase =
  'ask' | 'measuring' | 'done' | 'byHand' | CalibrationFailure;

type Result = 'none' | 'back' | 'asked' | 'done' | 'failed' | 'byHand';

const getPhase = (
  calibrating: boolean,
  result: Result,
  error: CalibrationErrorCode | undefined,
): CalibrationPhase => {
  if (calibrating || result === 'asked') {
    return 'measuring';
  }
  if (result === 'done' || result === 'back') {
    return 'done';
  }
  if (result === 'byHand') {
    return result;
  }
  if (result === 'failed') {
    return getFailure(error);
  }
  return 'ask';
};

export type CalibrationFlow = {
  phase: CalibrationPhase;
  sungTake?: SungTakeState;
  primary: CalibrationAction;
  secondary: CalibrationAction;
  toggleByHand: () => void;
};

export const useCalibrationFlow = (
  prompt: CalibrationPrompt,
  onClose: () => void,
): CalibrationFlow => {
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const song = useTakeSong(projectId);
  const voiceFollows = useEngineStore((state) => state.voiceLevel.missing);
  const calibrating = useEngineStore((state) => state.calibrating);
  const error = useEngineStore((state) => state.calibrationError);
  const [result, setResult] = useState<Result>('none');
  const setOutputChange = useProjectStore(
    (state) => state.setCalibrationOutputChange,
  );
  const phase = getPhase(calibrating, result, error);
  const take = getAskedTake(prompt);
  useTimingBack(
    take !== undefined && (result === 'none' || result === 'back'),
    (back) => {
      setResult(back ? 'back' : 'none');
    },
  );
  const shownRef = useRef(false);
  const isShown = () => shownRef.current;
  useEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
    };
  }, []);

  const sung = useSungTake(projectId, () => {
    if (isShown()) {
      onClose();
    }
  });
  const shownTake = prompt === 'take' && phase === 'done' ? sung : undefined;

  const measure = () => {
    setResult('asked');
    void engine.microphoneAccess.use().then(async (allowed) => {
      if (!isShown()) {
        return;
      }
      if (!allowed) {
        onClose();
        return;
      }
      setOutputChange(undefined);
      const calibrated = await engine.calibration.calibrate();
      if (!isShown()) {
        return;
      }
      const { calibrationError } = engine.store.get();
      if (
        calibrationError === 'outputChanged' ||
        calibrationError === 'outputLagGrew'
      ) {
        setOutputChange(calibrationError);
        onClose();
        return;
      }
      setResult(calibrated ? 'done' : 'failed');
    });
  };
  const finish = () => {
    onClose();
    if (take) {
      goOnFromTiming(take, song);
    }
  };
  const finishByHand = () => {
    if (take && engine.store.get().latencySource === 'estimated') {
      engine.calibration.skip();
    }
    finish();
  };
  const toggleByHand = () => {
    setResult(result === 'byHand' ? 'none' : 'byHand');
  };

  const retry = {
    label: t('pages.project.calibration.tryAgain'),
    onClick: measure,
  };
  const byHand = {
    label: t('pages.project.calibration.byHand.open'),
    onClick: toggleByHand,
  };
  const goOnLabel = voiceFollows
    ? t('pages.project.calibration.next')
    : t('pages.project.calibration.start');
  const finishLabel = take ? goOnLabel : t('pages.project.calibration.done');
  const actions: Record<
    CalibrationPhase,
    Pick<CalibrationFlow, 'primary' | 'secondary'>
  > = {
    ask: {
      primary: {
        label: t('pages.project.calibration.calibrate'),
        onClick: measure,
      },
      secondary: byHand,
    },
    measuring: {
      primary: { label: t('pages.project.calibration.listening.button') },
      secondary: { label: byHand.label },
    },
    done:
      shownTake && shownTake.state !== 'same'
        ? {
            primary: {
              label: t('pages.project.calibration.take.move'),
              onClick: shownTake.moving ? undefined : shownTake.move,
            },
            secondary: {
              label: t('pages.project.calibration.take.leave'),
              onClick: shownTake.moving ? undefined : finish,
            },
          }
        : {
            primary: { label: finishLabel, onClick: finish },
            secondary: {
              label: t('pages.project.calibration.again'),
              onClick: measure,
            },
          },
    byHand: {
      primary: { label: finishLabel, onClick: finishByHand },
      secondary: {
        label: t('pages.project.calibration.byHand.automatic'),
        onClick: toggleByHand,
      },
    },
    noisy: { primary: retry, secondary: byHand },
    quiet: { primary: retry, secondary: byHand },
    unsteady: { primary: retry, secondary: byHand },
    silent: { primary: retry, secondary: byHand },
    failed: { primary: retry, secondary: byHand },
  };

  return {
    phase,
    sungTake: shownTake?.state,
    ...actions[phase],
    toggleByHand,
  };
};
