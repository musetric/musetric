import CloseIcon from '@mui/icons-material/Close';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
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

const quietText = '#d0d3d8';
const crossSize = 36;
const crossSx = {
  flexShrink: 0,
  width: crossSize,
  height: crossSize,
  color: quietText,
};

export type NoticeCardProps = {
  notice: Notice;
  lifeMs?: number;
  foldable: boolean;
  onPress: (button: NoticeButton) => void;
  onFold: () => void;
  onLeave: () => void;
};

export const NoticeCard: FC<NoticeCardProps> = (props) => {
  const { notice, lifeMs, foldable, onPress, onFold, onLeave } = props;
  const { t } = useTranslation();
  const { title, text, main, second } = notice;
  const closable = isClosable(notice);

  const words = (
    <>
      <Typography
        component='span'
        sx={{
          display: 'block',
          py: 1.5,
          fontSize: 16,
          fontWeight: 600,
          lineHeight: '20px',
        }}
      >
        {title}
      </Typography>
      {text !== undefined && (
        <Typography
          component='span'
          sx={{
            display: 'block',
            mt: -0.5,
            fontSize: 14,
            lineHeight: '19px',
            color: quietText,
            overflowWrap: 'anywhere',
          }}
        >
          {text}
        </Typography>
      )}
    </>
  );

  return (
    <>
      <NoticeSign notice={notice} size={36} lifeMs={lifeMs} />
      <Box sx={{ flexGrow: 1, minWidth: 0, pt: 0.5 }}>
        {foldable && hasMoreToRead(notice) ? (
          <ButtonBase
            disableRipple
            aria-expanded
            onClick={onFold}
            sx={{
              display: 'block',
              width: '100%',
              borderRadius: 2,
              font: 'inherit',
              textAlign: 'left',
              '&.Mui-focusVisible': {
                outline: '2px solid',
                outlineColor: 'primary.main',
              },
            }}
          >
            {words}
          </ButtonBase>
        ) : (
          words
        )}
        {main && (
          <Box
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 1.5,
              mt: '11px',
              mr: `-${crossSize + 12}px`,
            }}
          >
            <Button
              variant='contained'
              disabled={main.disabled}
              onClick={() => {
                onPress(main);
              }}
              sx={{
                height: crossSize,
                px: 4,
                borderRadius: 4.5,
                fontSize: 15,
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}
            >
              {main.name}
            </Button>
            {second && (
              <Button
                disabled={second.disabled}
                onClick={() => {
                  onPress(second);
                }}
                sx={{
                  height: crossSize,
                  px: 3,
                  borderRadius: 4.5,
                  fontSize: 15,
                }}
              >
                {second.name}
              </Button>
            )}
          </Box>
        )}
      </Box>
      {closable && (
        <IconButton
          aria-label={t('app.notices.close')}
          onClick={onLeave}
          sx={crossSx}
        >
          <CloseIcon sx={{ fontSize: 20 }} />
        </IconButton>
      )}
      {!closable && foldable && (
        <IconButton
          aria-label={t('app.notices.fold')}
          onClick={onFold}
          sx={crossSx}
        >
          <KeyboardArrowUpIcon sx={{ fontSize: 20 }} />
        </IconButton>
      )}
    </>
  );
};
