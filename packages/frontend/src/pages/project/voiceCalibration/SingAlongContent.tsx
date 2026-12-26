import { type api } from '@musetric/api';
import { quietRoomDb } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationAction } from '../calibration/CalibrationFrame.js';
import {
  CalibrationHandle,
  type HandleWords,
} from '../calibration/CalibrationHandle.js';
import { HandleFrame } from '../calibration/HandleFrame.js';
import { SoundsPicture } from '../calibration/SoundsPicture.js';
import { SingAlongRing } from './SingAlongRing.js';
import { type SingAlongStep, useSingAlong } from './useSingAlong.js';
import { useVoiceActions } from './useVoiceActions.js';
import { useVoiceSlider } from './useVoiceSlider.js';
import { getVoiceHandle } from './voiceHandle.js';
import { describeStanding } from './voiceWords.js';

const describeStep = (
  t: TFunction,
  step: SingAlongStep,
  standing: HandleWords | undefined,
): HandleWords => {
  const settled = standing ?? {
    text: t('pages.project.voiceCalibration.words.alone'),
    tone: 'calm',
  };
  const messages: Record<SingAlongStep['kind'], HandleWords> = {
    ready: settled,
    quiet: {
      text: t('pages.project.voiceCalibration.words.silentFirst'),
      tone: 'calm',
    },
    singing: {
      text: t('pages.project.voiceCalibration.words.singing'),
      tone: 'working',
    },
    measuring: {
      text: t('pages.project.voiceCalibration.words.listening'),
      tone: 'calm',
    },
    short: {
      text: t('pages.project.voiceCalibration.words.short'),
      tone: 'wrong',
    },
    failed: {
      text: t('pages.project.voiceCalibration.words.failed'),
      tone: 'wrong',
    },
    set:
      step.kind === 'set' && step.overRoomDb < quietRoomDb
        ? {
            text: t('pages.project.voiceCalibration.words.room'),
            tone: 'wrong',
          }
        : settled,
  };
  return messages[step.kind];
};

const runningKinds: ReadonlySet<SingAlongStep['kind']> = new Set([
  'quiet',
  'singing',
  'measuring',
]);

const missedKinds: ReadonlySet<SingAlongStep['kind']> = new Set([
  'short',
  'failed',
]);

export type SingAlongContentProps = {
  lead: api.leadLoudness.get.Response | undefined;
  finish: Required<CalibrationAction>;
};

export const SingAlongContent: FC<SingAlongContentProps> = (props) => {
  const { lead, finish } = props;
  const { t } = useTranslation();
  const { step, turned, sing, stop, turn, keep } = useSingAlong(lead);
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const { refused } = voiceLevel;
  const hasSinger = lead !== undefined;
  const handle = getVoiceHandle(turned, voiceLevel);
  const slider = useVoiceSlider({
    handle,
    markLabel: hasSinger
      ? t('pages.project.voiceCalibration.number.singer')
      : t('pages.project.voiceCalibration.number.usual'),
    onTurn: turn,
  });
  const actions = useVoiceActions(
    {
      running: runningKinds.has(step.kind),
      missed: missedKinds.has(step.kind),
      again: step.kind !== 'ready',
      turned: turned.hand !== undefined,
      sing,
      stop,
      keep,
    },
    finish,
  );

  return (
    <HandleFrame
      {...actions}
      handle={
        <CalibrationHandle
          words={
            refused
              ? {
                  text: t('pages.project.voiceCalibration.words.refused'),
                  tone: 'wrong',
                }
              : describeStep(t, step, describeStanding(t, handle, hasSinger))
          }
          slider={slider}
        />
      }
      picture={
        <SoundsPicture>
          <SingAlongRing singing={step.kind === 'singing'} />
        </SoundsPicture>
      }
    />
  );
};
