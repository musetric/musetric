import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Typography,
} from '@mui/material';
import {
  decibelsOfLevel,
  leastSungSeconds,
  mostVoiceBalance,
  type VoiceLevelMeasure,
  voiceOverSongDb,
} from '@musetric/engine';
import { type FC, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';

const phraseSeconds = 8;

const waitSecond = async () =>
  new Promise((resolve) => {
    setTimeout(resolve, 1000);
  });

const useMeasureText = () => {
  const { t } = useTranslation();
  return (measure: VoiceLevelMeasure) => {
    if (measure.kind === 'short') {
      return t('pages.project.audioSettings.monitoring.calibrate.short', {
        seconds: measure.sungSeconds.toFixed(1),
        least: leastSungSeconds,
      });
    }
    if (measure.wantedLevel > mostVoiceBalance) {
      return t('pages.project.audioSettings.monitoring.calibrate.quiet', {
        value: decibelsOfLevel(mostVoiceBalance, measure.wantedLevel).toFixed(
          1,
        ),
      });
    }
    return t('pages.project.audioSettings.monitoring.calibrate.measured', {
      value: voiceOverSongDb,
    });
  };
};

type Step =
  | { kind: 'ready' }
  | { kind: 'singing'; left: number }
  | { kind: 'measured'; measure: VoiceLevelMeasure }
  | { kind: 'failed' };

export type VoiceLevelDialogProps = {
  open: boolean;
  onClose: () => void;
};

export const VoiceLevelDialog: FC<VoiceLevelDialogProps> = (props) => {
  const { open, onClose } = props;
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>({ kind: 'ready' });
  const cancelledRef = useRef(false);
  const isCancelled = () => cancelledRef.current;
  const describe = useMeasureText();

  const close = () => {
    cancelledRef.current = true;
    setStep({ kind: 'ready' });
    onClose();
  };

  const singAlong = async (started: boolean) => {
    try {
      if (started) {
        await engine.player.play();
      }
      for (let left = phraseSeconds; left > 0 && !isCancelled(); left--) {
        setStep({ kind: 'singing', left });
        await waitSecond();
      }
    } finally {
      if (started) {
        await engine.player.stop();
      }
    }
  };

  const sing = async () => {
    cancelledRef.current = false;
    setStep({ kind: 'singing', left: phraseSeconds });
    try {
      await engine.monitoring.startLevelMeasure();
      const started = !engine.store.get().transport.playing;
      const sung = await singAlong(started).then(
        () => true,
        (error: unknown) => {
          console.error('The song did not play for the measure', error);
          return false;
        },
      );
      const measure = await engine.monitoring.finishLevelMeasure();
      if (!isCancelled()) {
        setStep(sung ? { kind: 'measured', measure } : { kind: 'failed' });
      }
    } catch (error) {
      console.error('The voice was not measured', error);
      if (!isCancelled()) {
        setStep({ kind: 'failed' });
      }
    }
  };

  const kept =
    step.kind === 'measured' && step.measure.kind === 'measured'
      ? step.measure.level
      : undefined;

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth='xs'>
      <DialogTitle>
        {t('pages.project.audioSettings.monitoring.calibrate.title')}
      </DialogTitle>
      <DialogContent>
        {step.kind === 'ready' && (
          <Typography variant='body2' sx={{ color: 'text.secondary' }}>
            {t('pages.project.audioSettings.monitoring.calibrate.ready', {
              seconds: phraseSeconds,
            })}
          </Typography>
        )}
        {step.kind === 'singing' && (
          <>
            <Typography variant='body2'>
              {t('pages.project.audioSettings.monitoring.calibrate.singing', {
                seconds: step.left,
              })}
            </Typography>
            <LinearProgress
              variant='determinate'
              value={((phraseSeconds - step.left) / phraseSeconds) * 100}
              sx={{ mt: 2 }}
            />
          </>
        )}
        {step.kind === 'measured' && (
          <Typography variant='body2'>{describe(step.measure)}</Typography>
        )}
        {step.kind === 'failed' && (
          <Typography variant='body2' sx={{ color: 'warning.main' }}>
            {t('pages.project.audioSettings.monitoring.calibrate.failed')}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>
          {t('pages.project.audioSettings.monitoring.calibrate.cancel')}
        </Button>
        {(step.kind === 'ready' ||
          step.kind === 'failed' ||
          step.kind === 'measured') && (
          <Button
            variant={step.kind === 'ready' ? 'contained' : 'text'}
            onClick={() => {
              void sing();
            }}
          >
            {step.kind === 'ready'
              ? t('pages.project.audioSettings.monitoring.calibrate.begin')
              : t('pages.project.audioSettings.monitoring.calibrate.again')}
          </Button>
        )}
        {kept !== undefined && (
          <Button
            variant='contained'
            onClick={() => {
              engine.monitoring.keepLevel(kept);
              close();
            }}
          >
            {t('pages.project.audioSettings.monitoring.calibrate.keep')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};
