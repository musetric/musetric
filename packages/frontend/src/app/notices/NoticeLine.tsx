import CloseIcon from '@mui/icons-material/Close';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import { Box, Button, ButtonBase, IconButton, Typography } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import {
  hasMoreToRead,
  isClosable,
  type Notice,
  type NoticeButton,
} from './notice.js';
import { NoticeSign } from './NoticeSign.js';

const wordsSx = {
  display: 'flex',
  flexGrow: 1,
  minWidth: 0,
  alignItems: 'center',
  justifyContent: 'flex-start',
  gap: 2,
  height: '100%',
  borderRadius: 5,
  font: 'inherit',
  '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main' },
};

export type NoticeLineProps = {
  notice: Notice;
  lifeMs?: number;
  waiting: number;
  onPress: (button: NoticeButton) => void;
  onOpen: () => void;
  onLeave: () => void;
  onAll: () => void;
};

export const NoticeLine: FC<NoticeLineProps> = (props) => {
  const { notice, lifeMs, waiting, onPress, onOpen, onLeave, onAll } = props;
  const { t } = useTranslation();
  const { title, line, main } = notice;
  const readable = hasMoreToRead(notice);

  const words = (
    <>
      <NoticeSign notice={notice} size={34} lifeMs={lifeMs} />
      <Typography
        component='span'
        noWrap
        sx={{ fontSize: 15, fontWeight: 600, lineHeight: '20px' }}
      >
        {line ?? title}
      </Typography>
    </>
  );

  return (
    <>
      {readable ? (
        <ButtonBase
          disableRipple
          aria-expanded={false}
          onClick={onOpen}
          sx={wordsSx}
        >
          {words}
          <KeyboardArrowDownIcon
            sx={{ fontSize: 20, ml: '-6px', color: '#a7adb7' }}
          />
        </ButtonBase>
      ) : (
        <Box sx={wordsSx}>{words}</Box>
      )}
      {main?.short !== undefined && (
        <Button
          variant='contained'
          disabled={main.disabled}
          onClick={() => {
            onPress(main);
          }}
          sx={{
            position: 'relative',
            flexShrink: 0,
            height: 32,
            px: 3.25,
            borderRadius: 4,
            fontSize: 14,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            '@media (any-pointer: coarse)': {
              '&::after': {
                content: '""',
                position: 'absolute',
                inset: '-6px 0',
              },
            },
          }}
        >
          {main.short}
        </Button>
      )}
      {!readable && !main && isClosable(notice) && (
        <IconButton
          aria-label={t('app.notices.close')}
          onClick={onLeave}
          sx={{ flexShrink: 0, width: 32, height: 32, color: '#d0d3d8' }}
        >
          <CloseIcon sx={{ fontSize: 20 }} />
        </IconButton>
      )}
      {waiting > 0 && (
        <ButtonBase
          aria-label={t('app.notices.all', { count: waiting + 1 })}
          onClick={onAll}
          sx={{
            position: 'absolute',
            top: -6,
            right: -4,
            px: 1.25,
            height: 20,
            borderRadius: 2.5,
            backgroundColor: 'primary.main',
            color: '#10202e',
            fontSize: 12,
            fontWeight: 700,
            boxShadow: '0 0 0 2px #2e2e2e',
            '&::after': {
              content: '""',
              position: 'absolute',
              inset: '-10px -8px -6px',
            },
          }}
        >
          {t('app.notices.waiting', { value: waiting })}
        </ButtonBase>
      )}
    </>
  );
};
