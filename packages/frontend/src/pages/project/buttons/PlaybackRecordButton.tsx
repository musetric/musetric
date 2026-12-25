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
  getMarkedCalibration,
  isTakeArming,
  isTakeRunning,
  isTakeWriting,
  type MissingCalibration,
} from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { canPressRecord, pressRecord } from '../calibration/takeActions.js';
import { useProjectStore } from '../store.js';
import { useTakeSong } from '../takeSong.js';
import { HoldRing } from './HoldRing.js';
import { useLasting } from './useLasting.js';
import { useLongPress } from './useLongPress.js';

const ringAfterMs = 600;

export const PlaybackRecordButton: FC = () => {
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const song = useTakeSong(projectId);
  const arming = useEngineStore(isTakeArming);
  const running = useEngineStore(isTakeRunning);
  const writing = useEngineClock((clock, state) => isTakeWriting(state, clock));
  const looping = useEngineStore((state) => state.range !== undefined);
  const waiting = useProjectStore((state) => state.takeWaiting);
  const marked = useEngineStore(getMarkedCalibration);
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

  const waits = waiting || arming;
  const ringShown = useLasting(waits, ringAfterMs);
  const pressed = waits || running;
  const getTitle = () => {
    if (waiting) {
      return t('pages.project.player.controls.waitingToRecord');
    }
    if (arming) {
      return t('pages.project.player.controls.preparingMicrophone');
    }
    if (looping) {
      return running
        ? t('pages.project.loop.cancelTry')
        : t('pages.project.loop.recordTry');
    }
    return running
      ? t('pages.project.player.controls.stopRecording')
      : t('pages.project.player.controls.record', { name: recordingName });
  };
  const title = getTitle();
  const counting = running && !writing;
  const missingHints: Record<MissingCalibration, string> = {
    timing: t('pages.project.calibration.recordHint.timing'),
    voice: t('pages.project.calibration.recordHint.voice'),
    both: t('pages.project.calibration.recordHint.both'),
  };
  const calibrationHint = marked && !pressed ? missingHints[marked] : undefined;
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
            pressRecord(song);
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
          {ringShown && (
            <CircularProgress
              size={40}
              thickness={3}
              color='error'
              sx={{ position: 'absolute' }}
            />
          )}
          {counting ? (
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
