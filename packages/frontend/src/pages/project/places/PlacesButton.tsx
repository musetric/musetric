import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import { alpha, Box, ButtonBase, Tooltip } from '@mui/material';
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
  const recording = useEngineStore(isRecording);
  const looping = useEngineStore((state) => state.range !== undefined);
  const opened = useProjectStore((state) => state.openedPlace !== undefined);
  const change = useProjectStore((state) => state.placesChange);
  const setChange = useProjectStore((state) => state.setPlacesChange);

  const leaving = places.length === 0;
  const count = leaving ? (change?.before ?? 0) : places.length;
  if (count === 0 || looping) {
    return undefined;
  }

  const name = t('pages.project.places.toSing', { count });
  const fresh = change?.before === 0;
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
          ...(leaving && { animation: `${leave} 0.4s 1.15s ease-in forwards` }),
          ...(fresh && { animation: `${come} 0.25s ease-out` }),
          '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
        }}
      >
        <ButtonBase
          aria-label={name}
          aria-pressed={opened}
          disabled={recording || leaving}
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
              color: leaving
                ? 'text.primary'
                : alpha(theme.palette.common.white, 0.5),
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
          <PlaceOutlinedIcon sx={{ fontSize: 14 }} />
          {t('pages.project.places.count', { count })}
        </ButtonBase>
      </Box>
    </Tooltip>
  );
};
