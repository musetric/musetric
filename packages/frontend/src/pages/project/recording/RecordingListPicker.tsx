import { isRecording } from '@musetric/engine';
import { useQueryClient } from '@tanstack/react-query';
import { type FC, useEffect, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { PickerWindow } from '../../../components/window/PickerWindow.js';
import { useSheetScreen } from '../../../components/window/useSheetScreen.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pickerPlacements } from '../pickerPlacement.js';
import { useProjectStore } from '../store.js';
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
  const recording = useEngineStore(isRecording);
  const open = anchorEl !== undefined;
  const sheet = useSheetScreen(open);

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
    <PickerWindow
      title={t('pages.project.recording.title')}
      anchorEl={anchorEl}
      placement={pickerPlacements.below}
      contentWidth={528}
      onClose={() => {
        setAnchorEl(undefined);
        setRenamingRecordingId(undefined);
      }}
    >
      <RecordingList compact={sheet} />
    </PickerWindow>
  );
};
