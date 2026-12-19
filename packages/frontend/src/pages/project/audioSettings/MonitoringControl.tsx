import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Slider,
  Stack,
  Switch,
  Typography,
} from '@mui/material';
import {
  createLateVoiceReader,
  defaultHeadphones,
  isMonitoring,
  isRecording,
  type MonitoringOutput,
  type MonitoringRefusal,
  type MonitoringState,
  type MonitoringUnavailable,
  monitorLevelOf,
  mostBoostDb,
  mostVoiceDelayMs,
} from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playCrossedTick } from '../haptics.js';
import {
  loadHeadphonesAnswer,
  saveHeadphonesAnswer,
} from './headphonesAnswer.js';

const useRefusalText = () => {
  const { t } = useTranslation();
  const fullLevel = useEngineStore((state) =>
    monitorLevelOf(state.voiceLevel.gainDb, {
      boostDb: state.monitorBoostDb,
      percent: 100,
    }),
  );
  const outputs: Record<MonitoringOutput, () => string> = {
    speaker: () => t('pages.project.audioSettings.monitoring.output.speaker'),
    bluetooth: () =>
      t('pages.project.audioSettings.monitoring.output.bluetooth'),
    hdmi: () => t('pages.project.audioSettings.monitoring.output.hdmi'),
    wired: () => t('pages.project.audioSettings.monitoring.output.other'),
    usb: () => t('pages.project.audioSettings.monitoring.output.other'),
    usbHeadset: () => t('pages.project.audioSettings.monitoring.output.other'),
    other: () => t('pages.project.audioSettings.monitoring.output.other'),
  };
  return (refusal: MonitoringRefusal) => {
    if (refusal.kind === 'output') {
      return outputs[refusal.output]();
    }
    if (refusal.kind === 'unknownOutput') {
      return t('pages.project.audioSettings.monitoring.output.other');
    }
    if (refusal.kind === 'late') {
      return t('pages.project.audioSettings.monitoring.late', {
        value: refusal.delayMs.toFixed(1),
        most: Math.round(refusal.mostMs),
      });
    }
    if (refusal.kind === 'untimed') {
      return t('pages.project.audioSettings.monitoring.untimed');
    }
    if (refusal.kind === 'feedback') {
      const most = Math.floor((refusal.mostLevel / fullLevel) * 100);
      return most < 1
        ? t('pages.project.audioSettings.monitoring.feedback.always')
        : t('pages.project.audioSettings.monitoring.feedback.above', { most });
    }
    if (refusal.kind === 'noise') {
      const most = Math.floor((refusal.mostLevel / fullLevel) * 100);
      return most < 1
        ? t('pages.project.audioSettings.monitoring.noise.always')
        : t('pages.project.audioSettings.monitoring.noise.above', { most });
    }
    if (refusal.kind === 'take') {
      return t('pages.project.audioSettings.monitoring.take');
    }
    return t('pages.project.audioSettings.monitoring.failed');
  };
};

const useComputerText = () => {
  const { t } = useTranslation();
  const [readLateMs] = useState(() =>
    createLateVoiceReader(engine.opened.sampleRate),
  );
  const lateMs = useEngineStore(readLateMs);
  return () =>
    lateMs === undefined
      ? t('pages.project.audioSettings.monitoring.unavailable.computer')
      : t('pages.project.audioSettings.monitoring.unavailable.computerLate', {
          value: lateMs,
          most: mostVoiceDelayMs,
        });
};

const useStatusText = (monitoring: MonitoringState): string | undefined => {
  const { t } = useTranslation();
  const describeRefusal = useRefusalText();
  const unavailable: Record<MonitoringUnavailable, () => string> = {
    needsApp: () =>
      t('pages.project.audioSettings.monitoring.unavailable.needsApp'),
    notOnComputer: useComputerText(),
  };
  if (monitoring.status === 'unavailable') {
    return unavailable[monitoring.reason]();
  }
  if (monitoring.status === 'opening') {
    return t('pages.project.audioSettings.monitoring.opening');
  }
  if (monitoring.status === 'heard') {
    return t('pages.project.audioSettings.monitoring.delay', {
      value: monitoring.delayMs.toFixed(1),
    });
  }
  if (monitoring.status === 'muted' || monitoring.status === 'refused') {
    return describeRefusal(monitoring.refusal);
  }
  if (monitoring.status === 'lost') {
    return t('pages.project.audioSettings.monitoring.lost');
  }
  return undefined;
};

export const MonitoringControl: FC = () => {
  const { t } = useTranslation();
  const monitoring = useEngineStore((state) => state.monitoring);
  const boostDb = useEngineStore((state) => state.monitorBoostDb);
  const reverb = useEngineStore((state) => state.monitorReverb);
  const recording = useEngineStore(isRecording);
  const timing = useEngineStore((state) => state.calibrating);
  const [asking, setAsking] = useState(false);
  const status = useStatusText(monitoring);
  const supported = engine.supports('monitoring');
  const on = useEngineStore(isMonitoring);
  const reverbPercent = Math.round(reverb * 100);

  return (
    <Stack sx={{ gap: 1 }}>
      <FormControlLabel
        label={t('pages.project.audioSettings.monitoring.title')}
        labelPlacement='start'
        sx={{ mx: 0, justifyContent: 'space-between' }}
        disabled={!supported || recording || timing}
        control={
          <Switch
            checked={on}
            slotProps={{
              input: {
                'aria-describedby': status ? 'monitoring-status' : undefined,
              },
            }}
            onChange={(_, checked) => {
              if (!checked) {
                engine.monitoring.close();
                return;
              }
              void engine.microphoneAccess.use().then((allowed) => {
                if (!allowed) {
                  return;
                }
                if (loadHeadphonesAnswer()) {
                  void engine.monitoring.open();
                  return;
                }
                setAsking(true);
              });
            }}
          />
        }
      />
      {status && (
        <Typography
          id='monitoring-status'
          variant='body2'
          sx={{
            color:
              monitoring.status === 'opening' ||
              monitoring.status === 'heard' ||
              monitoring.status === 'unavailable'
                ? 'text.secondary'
                : 'warning.main',
          }}
        >
          {status}
        </Typography>
      )}
      {on && (
        <>
          <Typography id='monitoring-boost' variant='body2'>
            {t('pages.project.audioSettings.monitoring.boost', {
              value: boostDb,
            })}
          </Typography>
          <Slider
            aria-labelledby='monitoring-boost'
            min={0}
            max={mostBoostDb}
            step={1}
            value={boostDb}
            color={boostDb > defaultHeadphones.boostDb ? 'warning' : 'primary'}
            onChange={(_, value) => {
              if (Array.isArray(value)) {
                return;
              }
              playCrossedTick(
                boostDb,
                value,
                1,
                (tick) => tick === defaultHeadphones.boostDb,
              );
              engine.monitoring.setBoost(value);
            }}
          />
          <Typography
            variant='caption'
            sx={{
              color:
                boostDb > defaultHeadphones.boostDb
                  ? 'warning.main'
                  : 'text.secondary',
            }}
          >
            {boostDb > defaultHeadphones.boostDb
              ? t('pages.project.audioSettings.monitoring.boostLoud', {
                  value: defaultHeadphones.boostDb,
                })
              : t('pages.project.audioSettings.monitoring.boostCaption')}
          </Typography>
          <Typography id='monitoring-reverb' variant='body2'>
            {t('pages.project.audioSettings.monitoring.reverb', {
              value: reverbPercent,
            })}
          </Typography>
          <Slider
            aria-labelledby='monitoring-reverb'
            min={0}
            max={100}
            step={5}
            value={reverbPercent}
            onChange={(_, value) => {
              if (Array.isArray(value)) {
                return;
              }
              playCrossedTick(reverbPercent, value, 5, (tick) => tick === 0);
              engine.monitoring.setReverb(value / 100);
            }}
          />
          <Typography variant='caption' sx={{ color: 'text.secondary' }}>
            {t('pages.project.audioSettings.monitoring.dry')}
          </Typography>
        </>
      )}
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        fullWidth
        maxWidth='xs'
      >
        <DialogTitle>
          {t('pages.project.audioSettings.monitoring.question.title')}
        </DialogTitle>
        <DialogContent>
          <Typography variant='body2' sx={{ color: 'text.secondary' }}>
            {t('pages.project.audioSettings.monitoring.question.text')}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAsking(false)}>
            {t('pages.project.audioSettings.monitoring.question.cancel')}
          </Button>
          <Button
            variant='contained'
            onClick={() => {
              setAsking(false);
              saveHeadphonesAnswer();
              void engine.monitoring.open();
            }}
          >
            {t('pages.project.audioSettings.monitoring.question.confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
};
