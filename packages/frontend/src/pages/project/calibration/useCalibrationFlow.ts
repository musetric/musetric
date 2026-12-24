import { type CalibrationErrorCode } from '@musetric/engine';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationPrompt, useProjectStore } from '../store.js';
import { type CalibrationAction } from './CalibrationFrame.js';
import { startTake } from './takeActions.js';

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

type Result = 'none' | 'done' | 'failed' | 'byHand';

const getPhase = (
  calibrating: boolean,
  result: Result,
  error: CalibrationErrorCode | undefined,
): CalibrationPhase => {
  if (calibrating) {
    return 'measuring';
  }
  if (result === 'done' || result === 'byHand') {
    return result;
  }
  if (result === 'failed') {
    return getFailure(error);
  }
  return 'ask';
};

export type CalibrationFlow = {
  phase: CalibrationPhase;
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
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const calibrating = useEngineStore((state) => state.calibrating);
  const error = useEngineStore((state) => state.calibrationError);
  const [result, setResult] = useState<Result>('none');
  const setOutputChange = useProjectStore(
    (state) => state.setCalibrationOutputChange,
  );
  const phase = getPhase(calibrating, result, error);
  const take = prompt === 'settings' ? undefined : prompt;

  const measure = () => {
    void engine.microphoneAccess.use().then(async (allowed) => {
      if (!allowed) {
        onClose();
        return;
      }
      setResult('none');
      setOutputChange(undefined);
      const calibrated = await engine.calibration.calibrate();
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
      startTake(take, { projectId, subtitle: subtitleQuery.data ?? [] });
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
  const finishLabel = take
    ? t('pages.project.calibration.start')
    : t('pages.project.calibration.done');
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
    done: {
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

  return { phase, ...actions[phase], toggleByHand };
};
