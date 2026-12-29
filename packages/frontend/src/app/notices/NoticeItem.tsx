import { Paper } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, useEffect, useEffectEvent } from 'react';
import { noticeEdge, noticeSurface } from '../theme/noticeLook.js';
import {
  getLifeMs,
  isClosable,
  type Notice,
  type NoticeButton,
} from './notice.js';
import { NoticeCard } from './NoticeCard.js';
import { NoticeLine } from './NoticeLine.js';
import { useSwipeAway } from './useSwipeAway.js';

const drop = keyframes`
  from { opacity: 0; transform: translateY(-14px) scale(0.96); }
`;

const getLineWidth = (notice: Notice) =>
  isClosable(notice) || notice.main
    ? { width: '100%', pr: 1 }
    : { maxWidth: 'min(100%, 100vw - 96px)', pr: 3 };

export type NoticeItemProps = {
  notice: Notice;
  open: boolean;
  stacked: boolean;
  waiting: number;
  onTurn: (open: boolean) => void;
  onLeave: () => void;
  onAll: () => void;
};

export const NoticeItem: FC<NoticeItemProps> = (props) => {
  const { notice, open, stacked, waiting, onTurn, onLeave, onAll } = props;
  const lifeMs = getLifeMs(notice);

  const swipe = useSwipeAway({
    asideOnly: stacked,
    onAway: () => {
      if (isClosable(notice)) {
        onLeave();
      } else {
        onTurn(false);
      }
    },
  });

  const see = useEffectEvent(() => notice.onSeen?.());
  const end = useEffectEvent(onLeave);
  useEffect(() => {
    see();
  }, []);
  useEffect(() => {
    if (lifeMs === undefined) {
      return undefined;
    }
    const timer = setTimeout(end, lifeMs);
    return () => {
      clearTimeout(timer);
    };
  }, [lifeMs, open]);

  const press = (button: NoticeButton) => {
    if (!button.keepsNotice) {
      onLeave();
    }
    button.press();
  };

  return (
    <Paper
      {...swipe}
      role='alert'
      elevation={0}
      sx={[
        {
          position: 'relative',
          display: 'flex',
          flexShrink: 0,
          backgroundColor: noticeSurface,
          pointerEvents: 'auto',
          userSelect: 'none',
          touchAction: stacked ? 'pan-y' : 'none',
          animation: `${drop} 0.26s cubic-bezier(0.2, 0.9, 0.3, 1.15)`,
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        },
        open
          ? {
              gap: 3,
              p: 3,
              borderRadius: '18px',
              boxShadow: `0 10px 28px #0009, ${noticeEdge}`,
            }
          : {
              alignItems: 'center',
              gap: 1,
              ...getLineWidth(notice),
              height: 40,
              mx: 'auto',
              pl: '3px',
              borderRadius: 5,
              boxShadow: `0 4px 14px #0007, ${noticeEdge}`,
            },
      ]}
    >
      {open ? (
        <NoticeCard
          notice={notice}
          lifeMs={lifeMs}
          foldable={!stacked}
          onPress={press}
          onFold={() => {
            onTurn(false);
          }}
          onLeave={onLeave}
        />
      ) : (
        <NoticeLine
          notice={notice}
          lifeMs={lifeMs}
          waiting={waiting}
          onPress={press}
          onOpen={() => {
            onTurn(true);
          }}
          onLeave={onLeave}
          onAll={onAll}
        />
      )}
    </Paper>
  );
};
