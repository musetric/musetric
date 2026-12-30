import HeadsetIcon from '@mui/icons-material/Headset';
import MicIcon from '@mui/icons-material/Mic';
import { type RouteStop, type SungPart } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { type Notice, type NoticeButton } from '../../app/notices/notice.js';
import { engine } from '../../engine/engine.js';
import { useEngineStore } from '../../engine/useEngineStore.js';
import { pressRecord } from './calibration/takeActions.js';
import { type TakeSong } from './takeSong.js';

const describeTry = (t: TFunction, sung: SungPart): string =>
  sung === 'kept'
    ? t('pages.project.route.try.kept')
    : t('pages.project.route.try.dropped');

const describeStop = (t: TFunction, stop: RouteStop): string => {
  const { run, sung } = stop;
  if (run === 'song') {
    return t('pages.project.route.song');
  }
  if (run === 'take') {
    return sung
      ? t('pages.project.take.ended.kept')
      : t('pages.project.route.take.unsung');
  }
  if (run === 'try') {
    return sung ? describeTry(t, sung) : t('pages.project.route.try.unsung');
  }
  return t('pages.project.route.calibration');
};

const getAgain = (
  t: TFunction,
  stop: RouteStop,
  song: TakeSong,
): NoticeButton | undefined => {
  if (stop.run === 'song') {
    const name = t('pages.project.player.failed.play');
    return {
      name,
      short: name,
      press: () => {
        void engine.player.play();
      },
    };
  }
  if (stop.run === 'take' || stop.run === 'try') {
    return {
      name: t('pages.project.take.refused.again'),
      short: t('app.notices.again'),
      press: () => {
        pressRecord(song);
      },
    };
  }
  return undefined;
};

export const getRouteNotice = (
  t: TFunction,
  stop: RouteStop,
  song: TakeSong,
  calibrating: boolean,
): Notice => {
  const output = stop.device === 'output';
  return {
    id: `routeChanged-${stop.run}`,
    kind: 'trouble',
    folded: true,
    Icon: output ? HeadsetIcon : MicIcon,
    title: output
      ? t('pages.project.route.output')
      : t('pages.project.route.microphone'),
    text: describeStop(t, stop),
    main: calibrating ? undefined : getAgain(t, stop, song),
  };
};

export const useRouteNotice = (song: TakeSong): Notice | undefined => {
  const { t } = useTranslation();
  const stop = useEngineStore((state) => state.routeStop);
  const calibrating = useEngineStore(
    (state) => state.calibrating || state.songAside !== undefined,
  );
  return stop && getRouteNotice(t, stop, song, calibrating);
};
