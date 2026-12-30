import { type SvgIcon } from '@mui/material';
import { doneNoticeMs } from '@musetric/engine';
import { noticeTints } from '../theme/noticeLook.js';

export type NoticeKind = 'now' | 'trouble' | 'advice' | 'done' | 'tip';

const tintOf: Record<NoticeKind, string> = {
  now: noticeTints.blue,
  trouble: noticeTints.red,
  advice: noticeTints.amber,
  done: noticeTints.green,
  tip: noticeTints.blue,
};

export type NoticeButton = {
  name: string;
  short?: string;
  disabled?: boolean;
  keepsNotice?: boolean;
  press: () => void;
};

export type Notice = {
  id: string;
  kind: NoticeKind;
  tint?: string;
  Icon: typeof SvgIcon;
  busy?: boolean;
  title: string;
  line?: string;
  text?: string;
  main?: NoticeButton;
  second?: NoticeButton;
  closable?: boolean;
  waits?: boolean;
  folded?: boolean;
  behindWindows?: boolean;
  onSeen?: () => void;
  onClose?: () => void;
};

export const getTint = (notice: Notice): string =>
  notice.tint ?? tintOf[notice.kind];

export const isClosable = (notice: Notice): boolean =>
  notice.closable ?? notice.kind !== 'now';

export const hasMoreToRead = (notice: Notice): boolean =>
  notice.text !== undefined || notice.second !== undefined;

export const comesOverWindows = (notice: Notice): boolean =>
  (notice.kind === 'trouble' || notice.kind === 'now') && !notice.behindWindows;

const tipMs = 12_000;

export const getLifeMs = (notice: Notice): number | undefined => {
  if (notice.kind === 'done') {
    return doneNoticeMs;
  }
  return notice.kind === 'tip' && !notice.waits ? tipMs : undefined;
};
