import { useMediaQuery } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { useQueryClient } from '@tanstack/react-query';
import { type FC, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { lowScreen } from '../../../components/lowScreen.js';
import { SheetWindow } from '../../../components/window/SheetWindow.js';
import { useSheetScreen } from '../../../components/window/useSheetScreen.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
import { RecordingActions } from './RecordingActions.js';
import { RecordingList } from './RecordingList.js';
import { refreshRecordingWaves } from './refreshRecordingWaves.js';

export const RecordingListPicker: FC = () => {
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const queryClient = useQueryClient();
  const anchorEl = useProjectStore((state) => state.recordingListAnchorEl);
  const setAnchorEl = useProjectStore(
    (state) => state.setRecordingListAnchorEl,
  );
  const setRenamingRecordingId = useProjectStore(
    (state) => state.setRenamingRecordingId,
  );
  const renaming = useProjectStore(
    (state) => state.renamingRecordingId !== undefined,
  );
  const recording = useEngineStore(isRecording);
  const open = anchorEl !== undefined;
  const sheet = useSheetScreen(open);
  const cramped = useMediaQuery(lowScreen) && renaming;
  const keyboardKeeperRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (!open || recording) return;
    return refreshRecordingWaves(engine.project, projectId, queryClient);
  }, [open, recording, projectId, queryClient]);

  useEffect(() => {
    if (recording) {
      setAnchorEl(undefined);
      setRenamingRecordingId(undefined);
    }
  }, [recording, setAnchorEl, setRenamingRecordingId]);

  return (
    <SheetWindow
      title={t('pages.project.recording.title')}
      action={
        cramped && (
          <RecordingActions onlyCreate keyboardKeeperRef={keyboardKeeperRef} />
        )
      }
      open={open}
      anchorEl={anchorEl}
      placement={pickerPlacements.below}
      contentWidth={528}
      disableGutters
      onClose={() => {
        setAnchorEl(undefined);
        setRenamingRecordingId(undefined);
      }}
    >
      <RecordingList
        compact={sheet}
        cramped={cramped}
        keyboardKeeperRef={keyboardKeeperRef}
      />
    </SheetWindow>
  );
};
