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
  decibelsOfLevel,
  isRecording,
  levelOfDecibels,
  type MonitoringOutput,
  type MonitoringRefusal,
  type MonitoringState,
  type MonitoringUnavailable,
  mostVoiceLevel,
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
import { VoiceLevelDialog } from './VoiceLevelDialog.js';

const quietestDb = -20;
const loudestDb = 10;

const useRefusalText = () => {
  const { t } = useTranslation();
  const outputs: Record<MonitoringOutput, () => string> = {
    speaker: () => t('pages.project.audioSettings.monitoring.output.speaker'),
    bluetooth: () =>
      t('pages.project.audioSettings.monitoring.output.bluetooth'),
    hdmi: () => t('pages.project.audioSettings.monitoring.output.hdmi'),
    wired: () => t('pages.project.audioSettings.monitoring.output.other'),
    usb: () => t('pages.project.audioSettings.monitoring.output.other'),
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
    return t('pages.project.audioSettings.monitoring.failed');
  };
};

const useStatusText = (monitoring: MonitoringState): string | undefined => {
  const { t } = useTranslation();
  const describeRefusal = useRefusalText();
  const unavailable: Record<MonitoringUnavailable, () => string> = {
    needsAndroidApp: () =>
      t('pages.project.audioSettings.monitoring.unavailable.needsAndroidApp'),
    notOnThisDevice: () =>
      t('pages.project.audioSettings.monitoring.unavailable.notOnThisDevice'),
  };
  if (monitoring.status === 'unavailable') {
    return unavailable[monitoring.reason]();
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
  const level = useEngineStore((state) => state.monitorLevel);
  const balance = useEngineStore((state) => state.monitorBalance);
  const calibrated = useEngineStore((state) => state.monitorCalibrated);
  const [calibrating, setCalibrating] = useState(false);
  const reverb = useEngineStore((state) => state.monitorReverb);
  const recording = useEngineStore(isRecording);
  const timing = useEngineStore((state) => state.calibrating);
  const [asking, setAsking] = useState(false);
  const status = useStatusText(monitoring);
  const supported = engine.supports('monitoring');
  const on =
    monitoring.status === 'opening' ||
    monitoring.status === 'heard' ||
    monitoring.status === 'muted';
  const levelDb = Math.round(decibelsOfLevel(balance, level));
  const mostDb = Math.min(
    loudestDb,
    Math.floor(decibelsOfLevel(balance, mostVoiceLevel)),
  );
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
              if (loadHeadphonesAnswer()) {
                void engine.monitoring.open();
                return;
              }
              setAsking(true);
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
          {!calibrated && (
            <Typography variant='body2' sx={{ color: 'text.secondary' }}>
              {t('pages.project.audioSettings.monitoring.calibrate.unset')}
            </Typography>
          )}
          <Button
            variant={calibrated ? 'outlined' : 'contained'}
            disabled={monitoring.status !== 'heard'}
            onClick={() => setCalibrating(true)}
          >
            {calibrated
              ? t('pages.project.audioSettings.monitoring.calibrate.redo')
              : t('pages.project.audioSettings.monitoring.calibrate.open')}
          </Button>
          <Typography id='monitoring-level' variant='body2'>
            {t('pages.project.audioSettings.monitoring.level', {
              value: levelDb > 0 ? `+${levelDb}` : levelDb,
            })}
          </Typography>
          <Slider
            aria-labelledby='monitoring-level'
            min={quietestDb}
            max={mostDb}
            step={1}
            marks={[{ value: 0 }]}
            value={levelDb}
            onChange={(_, value) => {
              if (Array.isArray(value)) {
                return;
              }
              playCrossedTick(levelDb, value, 1, (tick) => tick === 0);
              engine.monitoring.setLevel(levelOfDecibels(balance, value));
            }}
          />
          <Typography variant='caption' sx={{ color: 'text.secondary' }}>
            {t('pages.project.audioSettings.monitoring.balance')}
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
      <VoiceLevelDialog
        open={calibrating}
        onClose={() => setCalibrating(false)}
      />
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
