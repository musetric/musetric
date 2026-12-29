import { Box, ButtonBase } from '@mui/material';
import { type FC, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { noticeEdge, noticeSurface } from '../theme/noticeLook.js';
import { comesOverWindows, type Notice } from './notice.js';
import {
  changePage,
  emptyBook,
  followNotices,
  type NoticeBook,
  readNotices,
} from './noticeBook.js';
import { NoticeItem } from './NoticeItem.js';
import { noticeLevel, useNoticeLayer } from './useNoticeLayer.js';

export type NoticeBoardProps = {
  notices: readonly Notice[];
  busy: boolean;
};

export const NoticeBoard: FC<NoticeBoardProps> = (props) => {
  const { notices, busy } = props;
  const { t } = useTranslation();
  const [keptBook, setKeptBook] = useState<NoticeBook>(emptyBook);
  const book = followNotices(keptBook, notices, busy);
  if (book !== keptBook) {
    setKeptBook(book);
  }

  const told = readNotices(book, notices);
  const all = book.all && told.length > 1;
  const shown = all ? told : told.slice(0, 1);
  const waiting = told.length - shown.length;
  const urgent = shown.find(comesOverWindows);
  const layer = useNoticeLayer(urgent?.id);

  const showAll = (value: boolean) => {
    setKeptBook((state) => ({ ...state, all: value }));
  };

  return createPortal(
    shown.length > 0 && (
      <Box
        sx={{
          ...noticeLevel,
          position: 'fixed',
          top: 'max(8px, env(safe-area-inset-top))',
          left: 0,
          right: 0,
          mx: 'auto',
          width: 'min(420px, 100% - 16px)',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          maxHeight: 'calc(100dvh - 16px)',
          pointerEvents: 'none',
        }}
      >
        {all && (
          <Box
            onClick={() => {
              showAll(false);
            }}
            sx={{ position: 'fixed', inset: 0, pointerEvents: 'auto' }}
          />
        )}
        <Box
          sx={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            minHeight: 0,
            pointerEvents: all ? 'auto' : undefined,
            overflowY: all ? 'auto' : undefined,
          }}
        >
          {shown.map((notice) => {
            const open = all || book.pages[notice.id]?.open === true;
            return (
              <NoticeItem
                key={notice.id}
                notice={notice}
                open={open}
                stacked={all}
                waiting={waiting}
                onTurn={(value) => {
                  setKeptBook((state) =>
                    changePage(state, notice.id, { open: value }),
                  );
                }}
                onLeave={() => {
                  setKeptBook((state) =>
                    changePage(state, notice.id, { closed: true }),
                  );
                  notice.onClose?.();
                }}
                onAll={() => {
                  showAll(true);
                }}
              />
            );
          })}
        </Box>
        {waiting > 0 && book.pages[shown[0].id]?.open && (
          <ButtonBase
            onClick={() => {
              showAll(true);
            }}
            sx={{
              pointerEvents: 'auto',
              alignSelf: 'center',
              px: 3.5,
              py: 1.5,
              borderRadius: 4,
              backgroundColor: noticeSurface,
              boxShadow: `0 4px 14px #0007, ${noticeEdge}`,
              fontSize: 14,
              lineHeight: '20px',
            }}
          >
            {t('app.notices.more', { count: waiting })}
          </ButtonBase>
        )}
      </Box>
    ),
    layer,
  );
};
