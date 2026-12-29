import SdStorageIcon from '@mui/icons-material/SdStorage';
import { type api } from '@musetric/api';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

type Unsaved = {
  recording: api.recording.Item;
  cause: api.recording.UnsavedCause;
};

const findUnsaved = (recordings: readonly api.recording.Item[]): Unsaved[] =>
  recordings.flatMap((recording) =>
    [...new Set(recording.unsaved)].map((cause) => ({ recording, cause })),
  );

export const useUnsavedNotices = (): Notice[] => {
  const { t } = useTranslation();
  const recordings = useEngineStore((state) => state.recordings);
  const [asked, setAsked] = useState<readonly api.recording.Item[]>();
  const waiting = asked === recordings;

  return findUnsaved(recordings).flatMap((unsaved): Notice[] => {
    const { recording, cause } = unsaved;
    const { id, name } = recording;
    const notice = {
      id: `unsaved-${id}-${cause}-${recording.unsaved.length}`,
      kind: 'trouble',
      Icon: SdStorageIcon,
    } as const;
    if (cause === 'damaged') {
      return [
        {
          ...notice,
          title: t('pages.project.take.unsaved.damaged.title'),
          text: t('pages.project.take.unsaved.damaged.text', { name }),
        },
      ];
    }
    if (waiting) {
      return [];
    }
    const full = cause === 'diskFull';
    return [
      {
        ...notice,
        title: full
          ? t('pages.project.take.unsaved.diskFull.title')
          : t('pages.project.take.unsaved.failed.title'),
        text: full
          ? t('pages.project.take.unsaved.diskFull.text', { name })
          : t('pages.project.take.unsaved.failed.text', { name }),
        main: {
          name: t('app.notices.tryAgain'),
          short: t('app.notices.again'),
          press: () => {
            setAsked(recordings);
            engine.project.saveLeftTakes();
          },
        },
      },
    ];
  });
};
