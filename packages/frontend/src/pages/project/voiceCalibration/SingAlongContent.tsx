import { Box } from '@mui/material';
import { type api } from '@musetric/api';
import { quietRoomDb } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { HandleFrame } from '../calibration/HandleFrame.js';
import {
  HandleSentence,
  type HandleWords,
} from '../calibration/HandleSentence.js';
import { useBrokenCalibration } from '../calibration/useBrokenCalibration.js';
import { GainHandle } from './GainHandle.js';
import { SingAlongRing } from './SingAlongRing.js';
import { type SingAlongStep, useSingAlong } from './useSingAlong.js';
import { useVoiceActions, type VoiceFinish } from './useVoiceActions.js';
import { getVoiceHandle } from './voiceHandle.js';
import {
  describeBroken,
  describeRefusal,
  describeSilence,
  describeStanding,
} from './voiceWords.js';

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
    quiet: describeSilence(t),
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
  finish: VoiceFinish;
};

export const SingAlongContent: FC<SingAlongContentProps> = (props) => {
  const { lead, finish } = props;
  const { t } = useTranslation();
  const { step, turned, sing, stop, turn, keep } = useSingAlong(lead);
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const { refused } = voiceLevel;
  const hasSinger = lead !== undefined;
  const handle = getVoiceHandle(turned, voiceLevel);
  const broken = useBrokenCalibration('voice');
  const getWords = () => {
    if (refused) {
      return describeRefusal(t);
    }
    return broken
      ? describeBroken(t)
      : describeStep(t, step, describeStanding(t, handle, hasSinger));
  };
  const words = getWords();
  const actions = useVoiceActions(
    {
      running: !broken && runningKinds.has(step.kind),
      broken,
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
      actions={actions}
      handle={
        <GainHandle
          handle={handle}
          markLabel={
            hasSinger
              ? t('pages.project.voiceCalibration.number.singer')
              : t('pages.project.voiceCalibration.number.usual')
          }
          good={words.tone === 'good'}
          broken={broken}
          onTurn={turn}
        />
      }
      picture={
        <Box sx={{ height: '100%', display: 'grid', placeItems: 'center' }}>
          <SingAlongRing singing={!broken && step.kind === 'singing'} />
        </Box>
      }
      songLine={<HandleSentence words={words} />}
    />
  );
};
