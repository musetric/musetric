import MicIcon from '@mui/icons-material/Mic';
import ReplayRoundedIcon from '@mui/icons-material/ReplayRounded';
import { Box, Button, Stack } from '@mui/material';
import { type api } from '@musetric/api';
import {
  leastSungSeconds,
  quietRoomDb,
  singingSeconds,
} from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  type CalibrationAction,
  CalibrationFrame,
  type CalibrationMessage,
} from '../calibration/CalibrationFrame.js';
import { CalibrationSlider } from '../calibration/CalibrationSlider.js';
import { SingAlongRing } from './SingAlongRing.js';
import { useMicrophoneName } from './useMicrophoneName.js';
import { type SingAlongStep, useSingAlong } from './useSingAlong.js';
import {
  calm,
  describeLimit,
  describeOpened,
  describeSet,
  good,
  wrong,
} from './useVoiceMessage.js';
import {
  keepVoiceNumber,
  useVoiceNumber,
  useVoiceSlider,
} from './useVoiceNumber.js';
import { VoicePlaces } from './VoicePlaces.js';
import { VoiceStanding } from './VoiceStanding.js';

const describeSetAlone = (t: TFunction, raisedDb: number): string => {
  const value = Math.round(Math.abs(raisedDb));
  if (value === 0) {
    return t('pages.project.voiceCalibration.along.set.same');
  }
  return raisedDb > 0
    ? t('pages.project.voiceCalibration.along.set.raised', { value })
    : t('pages.project.voiceCalibration.along.set.lowered', { value });
};

const describeDone = (
  t: TFunction,
  step: Extract<SingAlongStep, { kind: 'set' }>,
  hasSinger: boolean,
): CalibrationMessage => {
  if (Math.round(step.restDb) !== 0) {
    return describeLimit(t, step.restDb);
  }
  return {
    headline: t('pages.project.voiceCalibration.set.title'),
    body:
      step.overRoomDb < quietRoomDb
        ? t('pages.project.voiceCalibration.along.room', {
            value: Math.round(step.overRoomDb),
          })
        : (hasSinger ? describeSet : describeSetAlone)(t, step.addedDb),
    color: good,
  };
};

const describeStep = (
  t: TFunction,
  step: SingAlongStep,
  hasSinger: boolean,
): CalibrationMessage => {
  if (step.kind === 'set') {
    return describeDone(t, step, hasSinger);
  }
  const messages: Record<typeof step.kind, CalibrationMessage> = {
    ready: {
      headline: t('pages.project.voiceCalibration.along.title', {
        seconds: singingSeconds,
      }),
      body: t('pages.project.voiceCalibration.along.text'),
      color: calm,
    },
    quiet: {
      headline: t('pages.project.voiceCalibration.along.quiet.title'),
      body: t('pages.project.voiceCalibration.along.quiet.text'),
      color: calm,
    },
    singing: {
      headline: t('pages.project.voiceCalibration.sing.title'),
      body: t('pages.project.voiceCalibration.along.sing'),
      color: calm,
    },
    measuring: {
      headline: t('pages.project.voiceCalibration.along.measuring.title'),
      body: t('pages.project.voiceCalibration.along.measuring.text'),
      color: calm,
    },
    short: {
      headline: t('pages.project.voiceCalibration.short.title'),
      body: t('pages.project.voiceCalibration.short.text', {
        seconds: leastSungSeconds,
      }),
      color: wrong,
    },
    failed: {
      headline: t('pages.project.voiceCalibration.failed.title'),
      body: t('pages.project.voiceCalibration.failed.text'),
      color: wrong,
    },
  };
  return messages[step.kind];
};

type SingAlongTold = {
  step: SingAlongStep;
  byHand: boolean;
  hasSinger: boolean;
  fromSettings: boolean;
};

const useSingAlongMessage = (told: SingAlongTold): CalibrationMessage => {
  const { step, byHand, hasSinger, fromSettings } = told;
  const { t } = useTranslation();
  const { refused, singerGainDb, set, asideDb } = useEngineStore(
    (state) => state.voiceLevel,
  );
  const sung = singerGainDb !== undefined;
  if (byHand) {
    return {
      headline: t('pages.project.voiceCalibration.hand.title'),
      body: sung
        ? t('pages.project.voiceCalibration.along.sung')
        : t('pages.project.voiceCalibration.along.guess'),
      color: calm,
    };
  }
  if (refused) {
    return {
      headline: t('pages.project.voiceCalibration.refused.title'),
      body: t('pages.project.voiceCalibration.refused.text'),
      color: wrong,
    };
  }
  return fromSettings && set && sung && step.kind === 'ready'
    ? describeOpened(t, Math.round(asideDb) || 0, singingSeconds)
    : describeStep(t, step, hasSinger);
};

const runningKinds: ReadonlySet<SingAlongStep['kind']> = new Set([
  'quiet',
  'singing',
  'measuring',
]);

export type SingAlongContentProps = {
  lead: api.leadLoudness.get.Response | undefined;
  fromSettings: boolean;
  finish: Required<CalibrationAction>;
};

export const SingAlongContent: FC<SingAlongContentProps> = (props) => {
  const { lead, fromSettings, finish } = props;
  const { t } = useTranslation();
  const microphone = useMicrophoneName();
  const { step, sing, stop } = useSingAlong(lead);
  const [byHand, setByHand] = useState(false);
  const refused = useEngineStore((state) => state.voiceLevel.refused);
  const number = useVoiceNumber();
  const slider = useVoiceSlider();
  const message = useSingAlongMessage({
    step,
    byHand,
    hasSinger: lead !== undefined,
    fromSettings,
  });
  const running = runningKinds.has(step.kind);
  const set = step.kind === 'set';

  const getPrimary = (): CalibrationAction | undefined => {
    if (byHand) {
      return {
        label: finish.label,
        onClick: () => {
          keepVoiceNumber();
          finish.onClick();
        },
      };
    }
    if (set) {
      return finish;
    }
    if (running || refused) {
      return undefined;
    }
    return {
      label:
        step.kind === 'ready'
          ? t('pages.project.voiceCalibration.sing.button')
          : t('pages.project.voiceCalibration.again'),
      onClick: sing,
    };
  };

  const getSecondary = (): CalibrationAction => {
    if (byHand) {
      return {
        label: t('pages.project.voiceCalibration.hand.sing'),
        onClick: () => {
          stop();
          setByHand(false);
        },
      };
    }
    return running
      ? {
          label: t('pages.project.voiceCalibration.stop'),
          onClick: stop,
        }
      : {
          label: t('pages.project.calibration.byHand.open'),
          onClick: () => {
            setByHand(true);
          },
        };
  };

  return (
    <CalibrationFrame
      device={{ icon: <MicIcon fontSize='small' />, name: microphone }}
      middle={
        byHand ? (
          <VoicePlaces
            picture={
              <VoiceStanding standing={number.standing} number={number.text} />
            }
          >
            <CalibrationSlider {...slider} />
          </VoicePlaces>
        ) : (
          <Stack sx={{ height: '100%', alignItems: 'center' }}>
            <Box sx={{ flex: '1 1 0', display: 'grid', placeItems: 'center' }}>
              <SingAlongRing singing={step.kind === 'singing'} />
            </Box>
            <Box sx={{ flex: 'none', height: 44 }}>
              {set && (
                <Button
                  startIcon={<ReplayRoundedIcon />}
                  onClick={sing}
                  sx={{ color: 'primary.main' }}
                >
                  {t('pages.project.voiceCalibration.again')}
                </Button>
              )}
            </Box>
          </Stack>
        )
      }
      message={message}
      secondary={getSecondary()}
      primary={getPrimary()}
    />
  );
};
