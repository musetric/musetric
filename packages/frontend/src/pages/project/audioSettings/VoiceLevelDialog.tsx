import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  Typography,
} from '@mui/material';
import {
  floorSeconds,
  leastGainDb,
  leastSungSeconds,
  mostGainDb,
  quietRoomDb,
  singingSeconds,
  type VoiceLevelMeasure,
} from '@musetric/engine';
import { type FC, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { CalibrationNumber } from '../calibration/CalibrationNumber.js';
import { startTake } from '../calibration/takeActions.js';
import { useCalibrationStep } from '../calibration/useCalibrationStep.js';
import { getAskedTake, useProjectStore } from '../store.js';
import { useTakeSong } from '../takeSong.js';
import {
  keepVoiceNumber,
  useVoiceNumberByHand,
} from '../voiceCalibration/useVoiceNumber.js';
import { signedDb } from './signedDb.js';

const wait = async (seconds: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, seconds * 1000);
  });

type Measured = Extract<VoiceLevelMeasure, { kind: 'measured' }>;

const useMeasureTexts = () => {
  const { t } = useTranslation();
  return (measure: Measured): string[] => {
    const texts = [t('pages.project.audioSettings.voiceLevel.measured')];
    if (measure.offDb < 0) {
      texts.push(
        t('pages.project.audioSettings.voiceLevel.quiet', {
          most: signedDb(mostGainDb),
          value: (-measure.offDb).toFixed(1),
        }),
      );
    }
    if (measure.offDb > 0) {
      texts.push(
        t('pages.project.audioSettings.voiceLevel.loud', {
          least: signedDb(leastGainDb),
          value: measure.offDb.toFixed(1),
        }),
      );
    }
    if (measure.overFloorDb < quietRoomDb) {
      texts.push(
        t('pages.project.audioSettings.voiceLevel.room', {
          value: measure.overFloorDb.toFixed(1),
        }),
      );
    }
    return texts;
  };
};

type Step =
  | { kind: 'ready' }
  | { kind: 'quiet' }
  | { kind: 'singing'; left: number }
  | { kind: 'measuring' }
  | { kind: 'done'; measure: VoiceLevelMeasure; keep: () => boolean }
  | { kind: 'failed' };

type StepTextProps = {
  step: Step;
};

const StepText: FC<StepTextProps> = (props) => {
  const { step } = props;
  const { t } = useTranslation();
  const describe = useMeasureTexts();
  if (step.kind === 'ready') {
    return (
      <Typography variant='body2' sx={{ color: 'text.secondary' }}>
        {t('pages.project.audioSettings.voiceLevel.ready', {
          seconds: singingSeconds,
        })}
      </Typography>
    );
  }
  if (step.kind === 'quiet') {
    return (
      <Typography variant='body2'>
        {t('pages.project.audioSettings.voiceLevel.quietRoom')}
      </Typography>
    );
  }
  if (step.kind === 'singing') {
    return (
      <>
        <Typography variant='body2'>
          {t('pages.project.audioSettings.voiceLevel.singing', {
            seconds: step.left,
          })}
        </Typography>
        <LinearProgress
          variant='determinate'
          value={((singingSeconds - step.left) / singingSeconds) * 100}
          sx={{ mt: 2 }}
        />
      </>
    );
  }
  if (step.kind === 'measuring') {
    return (
      <Typography variant='body2'>
        {t('pages.project.audioSettings.voiceLevel.measuring')}
      </Typography>
    );
  }
  if (step.kind === 'failed') {
    return (
      <Typography variant='body2' sx={{ color: 'warning.main' }}>
        {t('pages.project.audioSettings.voiceLevel.failed')}
      </Typography>
    );
  }
  if (step.measure.kind === 'short') {
    return (
      <Typography variant='body2' sx={{ color: 'warning.main' }}>
        {t('pages.project.audioSettings.voiceLevel.short', {
          seconds: step.measure.sungSeconds.toFixed(1),
          singing: step.measure.singingSeconds.toFixed(0),
          least: leastSungSeconds,
        })}
      </Typography>
    );
  }
  return (
    <Stack sx={{ gap: 1 }}>
      {describe(step.measure).map((text) => (
        <Typography key={text} variant='body2'>
          {text}
        </Typography>
      ))}
    </Stack>
  );
};

export type VoiceLevelDialogProps = {
  projectId: number;
};

export const VoiceLevelDialog: FC<VoiceLevelDialogProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const song = useTakeSong(projectId);
  const prompt = useProjectStore((state) => state.voiceLevelPrompt);
  const setPrompt = useProjectStore((state) => state.setVoiceLevelPrompt);
  const open = prompt !== undefined;
  const wayStep = useCalibrationStep(prompt);
  const take = getAskedTake(prompt);
  const [step, setStep] = useState<Step>({ kind: 'ready' });
  const [byHand, setByHand] = useState(false);
  const number = useVoiceNumberByHand(false);
  const cancelledRef = useRef(false);
  const isCancelled = () => cancelledRef.current;

  const close = () => {
    cancelledRef.current = true;
    setStep({ kind: 'ready' });
    setByHand(false);
    setPrompt(undefined);
  };

  const finish = () => {
    close();
    if (take) {
      startTake(take, song);
    }
  };

  const singAlong = async (markSinging: () => void) => {
    const started = !engine.store.get().transport.playing;
    try {
      if (started) {
        await engine.player.play();
      }
      await wait(floorSeconds);
      markSinging();
      for (let left = singingSeconds; left > 0 && !isCancelled(); left--) {
        setStep({ kind: 'singing', left });
        await wait(1);
      }
    } finally {
      if (started) {
        await engine.player.stop();
      }
    }
  };

  const sing = async () => {
    cancelledRef.current = false;
    if (!(await engine.microphoneAccess.use())) {
      return;
    }
    setStep({ kind: 'quiet' });
    try {
      const listening = await engine.voiceLevel.listen(song.lead);
      const sung = await singAlong(listening.sing).then(
        () => true,
        (error: unknown) => {
          console.error('The song did not play for the voice level', error);
          return false;
        },
      );
      if (!isCancelled()) {
        setStep({ kind: 'measuring' });
      }
      const measure = await listening.finish();
      if (!isCancelled()) {
        setStep(
          sung
            ? { kind: 'done', measure, keep: listening.keep }
            : { kind: 'failed' },
        );
      }
    } catch (error) {
      console.error('The voice level was not measured', error);
      if (!isCancelled()) {
        setStep({ kind: 'failed' });
      }
    }
  };

  const canKeep =
    step.kind === 'done' && step.measure.kind === 'measured'
      ? step.keep
      : undefined;

  const resting =
    step.kind === 'ready' || step.kind === 'failed' || step.kind === 'done';

  const title = (
    <DialogTitle>
      {[t('pages.project.audioSettings.voiceLevel.title'), wayStep]
        .filter((text) => text !== undefined)
        .join(' · ')}
    </DialogTitle>
  );

  if (byHand) {
    return (
      <Dialog open={open} onClose={close} fullWidth maxWidth='xs'>
        {title}
        <DialogContent>
          <CalibrationNumber {...number} />
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setByHand(false);
            }}
          >
            {t('pages.project.voiceCalibration.byHand.sing')}
          </Button>
          <Button
            variant='contained'
            onClick={() => {
              keepVoiceNumber();
              finish();
            }}
          >
            {take
              ? t('pages.project.calibration.start')
              : t('pages.project.calibration.done')}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth='xs'>
      {title}
      <DialogContent>
        <StepText step={step} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>
          {t('pages.project.audioSettings.voiceLevel.cancel')}
        </Button>
        {resting && canKeep === undefined && (
          <Button
            onClick={() => {
              setStep({ kind: 'ready' });
              setByHand(true);
            }}
          >
            {t('pages.project.calibration.byHand.open')}
          </Button>
        )}
        {resting && (
          <Button
            variant={step.kind === 'ready' ? 'contained' : 'text'}
            onClick={() => {
              void sing();
            }}
          >
            {step.kind === 'ready'
              ? t('pages.project.audioSettings.voiceLevel.begin')
              : t('pages.project.audioSettings.voiceLevel.again')}
          </Button>
        )}
        {canKeep !== undefined && (
          <Button
            variant='contained'
            onClick={() => {
              if (canKeep()) {
                finish();
              } else {
                setStep({ kind: 'failed' });
              }
            }}
          >
            {t('pages.project.audioSettings.voiceLevel.keep')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};
