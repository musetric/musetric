import { type api } from '@musetric/api';
import {
  type EngineState,
  isPlaying,
  isRecording,
  isTakeArming,
} from '@musetric/engine';
import { type FC } from 'react';
import { type Notice } from '../../app/notices/notice.js';
import { NoticeBoard } from '../../app/notices/NoticeBoard.js';
import { useReceivedSongNotice } from '../../app/useReceivedSongNotice.js';
import { useEngineStore } from '../../engine/useEngineStore.js';
import { useProcessingFailedNotice } from '../processing/useProcessingFailedNotice.js';
import { useOctaveNotice } from './key/useOctaveNotice.js';
import { useLoopFailedNotice } from './loop/useLoopFailedNotice.js';
import { useInviteNotice } from './mix/useInviteNotice.js';
import { useOwnVoiceNotice } from './mix/useOwnVoiceNotice.js';
import { useExportFailedNotice } from './mixdown/useExportFailedNotice.js';
import { usePlayerFailedNotice } from './player/usePlayerFailedNotice.js';
import { useAfterTakeNotice } from './recording/afterTake/useAfterTakeNotice.js';
import { useRecordingFailedNotice } from './recording/useRecordingFailedNotice.js';
import { useSpeakerNotice } from './recording/useSpeakerNotice.js';
import { useTakeNotices } from './recording/useTakeNotices.js';
import { useUnsavedNotices } from './recording/useUnsavedNotices.js';
import { useSingingNotice } from './recording/whileSinging/useSingingNotice.js';
import { useTakeSong } from './takeSong.js';
import { useDoneNotice } from './useDoneNotice.js';
import { useRealtimeNotice } from './useRealtimeNotice.js';
import { useRouteNotice } from './useRouteNotice.js';

const isBusy = (state: EngineState) =>
  isPlaying(state) ||
  isRecording(state) ||
  isTakeArming(state) ||
  state.loopTryPhase !== undefined;

export type ProjectNoticesProps = {
  project: api.project.Item;
};

export const ProjectNotices: FC<ProjectNoticesProps> = (props) => {
  const { project } = props;
  const song = useTakeSong(project.id);
  const busy = useEngineStore(isBusy);
  const notices = [
    useRealtimeNotice(),
    useRouteNotice(song),
    ...useTakeNotices(song),
    usePlayerFailedNotice(),
    useLoopFailedNotice(project.id),
    useRecordingFailedNotice(),
    ...useUnsavedNotices(),
    useProcessingFailedNotice(),
    useExportFailedNotice(),
    useReceivedSongNotice(),
    useOwnVoiceNotice(),
    useDoneNotice(),
    useSingingNotice(project, song),
    useOctaveNotice(),
    useAfterTakeNotice(project, song),
    useSpeakerNotice(),
    useInviteNotice(),
  ].filter((notice): notice is Notice => notice !== undefined);

  return <NoticeBoard notices={notices} busy={busy} />;
};
