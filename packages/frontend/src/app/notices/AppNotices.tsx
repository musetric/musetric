import { type FC, useEffect } from 'react';
import { useProcessingFailedNotice } from '../../pages/processing/useProcessingFailedNotice.js';
import { followMixdownSaves } from '../../pages/project/mixdown/mixdownExport.js';
import { useExportFailedNotice } from '../../pages/project/mixdown/useExportFailedNotice.js';
import { useProjectStore } from '../../pages/project/store.js';
import { useDropFailedNotice } from '../../pages/projects/useDropFailedNotice.js';
import { routes } from '../router/routes.js';
import { useReceivedSongNotice } from '../useReceivedSongNotice.js';
import { type Notice } from './notice.js';
import { NoticeBoard } from './NoticeBoard.js';

export const AppNotices: FC = () => {
  const onList = routes.home.useMatch() !== undefined;
  const adding = routes.projectsCreate.useMatch() !== undefined;
  const inSong = useProjectStore(
    (state) => state.visitedProjectId !== undefined,
  );
  const processingFailed = useProcessingFailedNotice();
  const exportFailed = useExportFailedNotice();
  const dropFailed = useDropFailedNotice();
  const received = useReceivedSongNotice();
  useEffect(() => followMixdownSaves(), []);
  if (inSong) {
    return undefined;
  }

  const notices = [
    processingFailed,
    exportFailed,
    dropFailed,
    onList || adding ? undefined : received,
  ].filter((notice): notice is Notice => notice !== undefined);
  return <NoticeBoard notices={notices} busy={false} />;
};
