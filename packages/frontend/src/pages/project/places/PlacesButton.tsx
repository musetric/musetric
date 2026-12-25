import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import {
  alpha,
  Box,
  ButtonBase,
  CircularProgress,
  Tooltip,
} from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useKeepFromGestures } from '../recording/useKeepFromGestures.js';
import { useProjectStore } from '../store.js';
import { pictureLabelHeight } from '../visualization/pictureLabel.js';
import { closePlace, openPlace } from './placeActions.js';
import { PlacesGlint } from './PlacesGlint.js';
import { getButtonWords } from './placeWords.js';

const come = keyframes`
  from {
    opacity: 0;
  }
`;

const leave = keyframes`
  to {
    opacity: 0;
  }
`;

export const PlacesButton: FC = () => {
  const { t } = useTranslation();
  const keepFromGestures = useKeepFromGestures();
  const places = useEngineStore((state) => state.places) ?? [];
  const sought = useEngineStore((state) => state.placesSought);
  const recording = useEngineStore(isRecording);
  const looping = useEngineStore((state) => state.range !== undefined);
  const opened = useProjectStore((state) => state.openedPlace !== undefined);
  const change = useProjectStore((state) => state.placesChange);
  const setChange = useProjectStore((state) => state.setPlacesChange);

  const count = places.length;
  const leaving = count === 0 && !sought;
  if (looping || (leaving && !change)) {
    return undefined;
  }

  const { name, words } = getButtonWords(t, count, sought);
  const fresh = change?.before === 0 && !leaving;
  const endChange = () => {
    setChange(undefined);
  };

  return (
    <Tooltip title={name}>
      <Box
        ref={keepFromGestures}
        component='span'
        onAnimationEnd={(event) => {
          if (leaving && event.target === event.currentTarget) {
            endChange();
          }
        }}
        sx={{
          display: 'inline-flex',
          animation: leaving
            ? `${leave} 0.4s 1.15s ease-in forwards`
            : `${come} 0.25s ease-out`,
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        }}
      >
        <ButtonBase
          aria-label={name}
          aria-pressed={opened}
          aria-busy={sought}
          disabled={recording || sought || leaving}
          onClick={() => {
            if (opened) {
              closePlace();
            } else {
              void openPlace(places[0]);
            }
          }}
          sx={(theme) => ({
            position: 'relative',
            gap: 0.5,
            height: pictureLabelHeight,
            pl: 1,
            pr: 1.5,
            borderRadius: 1,
            bgcolor: 'background.default',
            color: opened ? 'primary.main' : 'text.primary',
            fontFamily: theme.typography.fontFamily,
            fontSize: '0.75rem',
            fontWeight: 600,
            lineHeight: 1,
            whiteSpace: 'nowrap',
            '&.Mui-disabled': {
              color: recording
                ? alpha(theme.palette.common.white, 0.5)
                : 'text.primary',
            },
            '@media (any-pointer: coarse)': {
              '&::after': {
                content: '""',
                position: 'absolute',
                inset: '-10px -2px',
              },
            },
          })}
        >
          {change && <PlacesGlint fresh={fresh} onEnd={endChange} />}
          {sought ? (
            <CircularProgress
              aria-hidden
              disableShrink
              color='inherit'
              size={14}
              thickness={6}
              sx={{
                '@media (prefers-reduced-motion: reduce)': {
                  animation: 'none',
                },
              }}
            />
          ) : (
            <PlaceOutlinedIcon sx={{ fontSize: 14 }} />
          )}
          {words}
        </ButtonBase>
      </Box>
    </Tooltip>
  );
};
