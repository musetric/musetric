import ContentCutIcon from '@mui/icons-material/ContentCut';
import MicIcon from '@mui/icons-material/Mic';
import MicOffIcon from '@mui/icons-material/MicOff';
import StopCircleIcon from '@mui/icons-material/StopCircle';
import { type EngineState } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { pressRecord } from '../calibration/takeActions.js';
import { useProjectStore } from '../store.js';
import { type TakeSong } from '../takeSong.js';
import { getAwaitedStart } from './awaitedStart.js';

const isCalibrating = (state: EngineState) => state.songAside !== undefined;

type NoticeWords = Pick<Notice, 'Icon' | 'title' | 'text' | 'main'>;

const useBrokenWords = () => {
  const { t } = useTranslation();
  const calibrating = useEngineStore(isCalibrating);
  const blocked = useEngineStore(
    (state) => state.microphoneAccess.status === 'blocked',
  );
  return (reason: 'microphone' | 'output'): NoticeWords => {
    if (reason === 'microphone' && blocked) {
      return {
        Icon: StopCircleIcon,
        title: t('pages.project.take.ended.access'),
        text: calibrating
          ? t('pages.project.take.broken.access')
          : t('pages.project.take.ended.kept'),
        main: {
          name: t('pages.project.take.ended.allow'),
          short: t('pages.project.audioSettings.access.allow'),
          press: () => {
            void engine.microphoneAccess.use();
          },
        },
      };
    }
    const stopped =
      reason === 'output'
        ? t('pages.project.take.ended.output')
        : t('pages.project.take.ended.microphone');
    return calibrating
      ? {
          Icon: StopCircleIcon,
          title: t('pages.project.take.broken.title'),
          text: t('pages.project.take.broken.text', { reason: stopped }),
        }
      : {
          Icon: StopCircleIcon,
          title: stopped,
          text: t('pages.project.take.ended.kept'),
        };
  };
};

type Refusal = NonNullable<EngineState['takeRefusal']>;

const useRefusedNotice = (song: TakeSong): Notice | undefined => {
  const { t } = useTranslation();
  const describeBroken = useBrokenWords();
  const reason = useEngineStore((state) => state.takeRefusal);
  const calibrating = useEngineStore(isCalibrating);
  if (!reason) {
    return undefined;
  }

  const notice = { id: `refused-${reason}`, kind: 'trouble' } as const;
  if (reason === 'microphone' || reason === 'output') {
    return { ...notice, ...describeBroken(reason) };
  }
  if (reason === 'ended') {
    return {
      ...notice,
      Icon: StopCircleIcon,
      title: t('pages.project.take.ended.host'),
      text: t('pages.project.take.ended.reached'),
    };
  }
  if (reason === 'cut') {
    return {
      ...notice,
      Icon: ContentCutIcon,
      title: t('pages.project.take.cut.title'),
      text: t('pages.project.take.cut.text'),
    };
  }
  const texts: Record<
    Exclude<Refusal, 'microphone' | 'output' | 'ended' | 'cut'>,
    string
  > = {
    held: t('pages.project.take.refused.held'),
    busy: t('pages.project.take.refused.busy'),
    failed: t('pages.project.take.refused.failed'),
    stopped: t('pages.project.take.refused.stopped'),
    unstarted: t('pages.project.take.refused.unstarted'),
    gone: t('pages.project.take.refused.gone'),
  };
  const repeats = reason === 'failed' || reason === 'unstarted';
  return {
    ...notice,
    Icon: MicOffIcon,
    title: t('pages.project.take.refused.title'),
    text: texts[reason],
    main:
      repeats && !calibrating
        ? {
            name: t('pages.project.take.refused.again'),
            short: t('app.notices.again'),
            press: () => {
              pressRecord(song);
            },
          }
        : undefined,
  };
};

const useSilentNotice = (): Notice | undefined => {
  const { t, i18n } = useTranslation();
  const seconds = useEngineStore((state) => state.takeLostSeconds);
  if (seconds === 0) {
    return undefined;
  }
  return {
    id: 'silent',
    kind: 'trouble',
    Icon: MicOffIcon,
    title: t('pages.project.take.silent.title', {
      seconds: new Intl.NumberFormat(i18n.language, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        maximumSignificantDigits: 2,
        roundingPriority: 'morePrecision',
      }).format(seconds),
    }),
    text: t('pages.project.take.silent.text'),
  };
};

export const useTakeNotices = (song: TakeSong): (Notice | undefined)[] => {
  const { t } = useTranslation();
  const awaited = useEngineStore(getAwaitedStart);
  const leftApp = useProjectStore((state) => state.takeEndedInBackground);
  const refused = useRefusedNotice(song);
  const silent = useSilentNotice();

  return [
    awaited && {
      id: 'preparing',
      kind: 'now',
      Icon: MicIcon,
      busy: true,
      title: t('pages.project.take.preparing.title'),
      text:
        awaited === 'song'
          ? t('pages.project.take.preparing.song')
          : t('pages.project.take.preparing.recording'),
    },
    refused,
    leftApp
      ? {
          id: 'leftApp',
          kind: 'trouble',
          Icon: StopCircleIcon,
          title: t('pages.project.take.ended.leftApp'),
          text: t('pages.project.take.ended.kept'),
          onClose: () => {
            useProjectStore.getState().setTakeEndedInBackground(false);
          },
        }
      : undefined,
    silent,
  ];
};
