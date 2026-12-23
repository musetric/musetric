import MicRoundedIcon from '@mui/icons-material/MicRounded';
import {
  Badge,
  Box,
  CircularProgress,
  IconButton,
  Tooltip,
} from '@mui/material';
import {
  getActiveRecording,
  getCalibrationNeeded,
  isRecording,
} from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEnginePosition } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { canPressRecord, pressRecord } from '../calibration/takeActions.js';
import { getBeatsToFrom } from '../loop/loopCountdown.js';
import { useProjectStore } from '../store.js';
import { HoldRing } from './HoldRing.js';
import { useLongPress } from './useLongPress.js';

export const PlaybackRecordButton: FC = () => {
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const recording = useEngineStore(isRecording);
  const stage = useEngineStore((state) => state.loopStage);
  const looping = stage !== undefined;
  const phase = useEngineStore((state) => state.loopTryPhase);
  const preparing = useEngineStore(
    (state) => state.microphonePreparing && state.transport.recording,
  );
  const beats = useEnginePosition((frameIndex, state) =>
    state.loopTryPhase === 'armed'
      ? getBeatsToFrom(frameIndex, state, engine.opened.sampleRate)
      : undefined,
  );
  const waiting = useProjectStore((state) => state.takeWaiting);
  const calibrationNeeded = useEngineStore(getCalibrationNeeded);
  const recordingName = useEngineStore(
    (state) => getActiveRecording(state)?.name,
  );
  const disabled = !useEngineStore(canPressRecord);
  const settingsOpen = useProjectStore((state) => state.audioSettingsOpen);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const longPress = useLongPress(() => {
    setAudioSettingsOpen(true);
  });

  const pressed = waiting || (looping ? phase !== undefined : recording);
  const getTitle = () => {
    if (preparing) {
      return t('pages.project.player.controls.preparingMicrophone');
    }
    if (looping) {
      return pressed
        ? t('pages.project.loop.cancelTry')
        : t('pages.project.loop.recordTry');
    }
    return pressed
      ? t('pages.project.player.controls.stopRecording')
      : t('pages.project.player.controls.record', { name: recordingName });
  };
  const title = getTitle();
  const writing = recording && phase !== 'armed';
  const calibrationHint =
    calibrationNeeded && !pressed
      ? t('pages.project.calibration.recordHint')
      : undefined;
  const holdHint = pressed
    ? undefined
    : t('pages.project.player.controls.holdHint');
  const hints = [calibrationHint, holdHint].filter(
    (hint) => hint !== undefined,
  );

  return (
    <Tooltip
      enterTouchDelay={0}
      title={
        settingsOpen || longPress.holding ? (
          ''
        ) : (
          <Box
            component='span'
            sx={{ display: 'flex', flexDirection: 'column' }}
          >
            <span>{title}</span>
            {hints.map((hint) => (
              <span key={hint}>{hint}</span>
            ))}
          </Box>
        )
      }
    >
      <Box
        component='span'
        sx={{ flex: 1, alignSelf: 'stretch', display: 'flex', ml: -1 }}
      >
        <IconButton
          aria-label={[title, ...hints].join('. ')}
          aria-pressed={pressed}
          aria-haspopup='dialog'
          color={writing ? 'inherit' : 'error'}
          disabled={disabled}
          {...longPress.handlers}
          onClick={() => {
            pressRecord(projectId);
          }}
          sx={{
            borderRadius: '999px 0 0 999px',
            flex: 1,
            position: 'relative',
            touchAction: 'manipulation',
            userSelect: 'none',
            WebkitTouchCallout: 'none',
          }}
        >
          <HoldRing holding={longPress.holding} />
          {(preparing || waiting) && (
            <CircularProgress
              size={40}
              thickness={3}
              color='error'
              sx={{ position: 'absolute' }}
            />
          )}
          {phase === 'armed' ? (
            <Badge
              badgeContent={beats}
              color='error'
              invisible={beats === undefined}
            >
              <Box
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: '50%',
                  border: 2,
                  borderColor: 'error.main',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <MicRoundedIcon fontSize='small' />
              </Box>
            </Badge>
          ) : (
            <Badge
              variant='dot'
              color='warning'
              invisible={calibrationHint === undefined}
            >
              <MicRoundedIcon />
            </Badge>
          )}
        </IconButton>
      </Box>
    </Tooltip>
  );
};
