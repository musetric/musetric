import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import { alpha, Box, ButtonBase, CircularProgress } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import {
  isNothingToSingAgain,
  isRecording,
  stepPlaces,
} from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useKeepFromGestures } from '../recording/useKeepFromGestures.js';
import { useProjectStore } from '../store.js';
import { pictureLabelHeight } from '../visualization/pictureLabel.js';
import { openPlaces, stepToPlace } from './placeActions.js';
import { PlacesGlint } from './PlacesGlint.js';

const arrowWidth = 28;
const touchWidth = 40;
const touchReach = 10;
const wordWidth = 46;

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

type PlacesArrowProps = {
  step: 1 | -1;
};

const PlacesArrow: FC<PlacesArrowProps> = (props) => {
  const { step } = props;
  const { t } = useTranslation();
  const leads = useEngineStore(
    (state) => stepPlaces(state, step) !== undefined,
  );
  const recording = useEngineStore(isRecording);
  const next = step === 1;
  const Icon = next ? ChevronRightRoundedIcon : ChevronLeftRoundedIcon;

  return (
    <ButtonBase
      aria-label={
        next
          ? t('pages.project.places.next')
          : t('pages.project.places.previous')
      }
      disabled={!leads || recording}
      onClick={() => {
        stepToPlace(step);
      }}
      sx={{
        position: 'relative',
        zIndex: 1,
        flexShrink: 0,
        justifyContent: next ? 'flex-end' : 'flex-start',
        width: arrowWidth,
        height: '100%',
        borderRadius: 1,
        '&.Mui-disabled': { opacity: 0.35, pointerEvents: 'auto' },
        '@media (any-pointer: coarse)': {
          '&::after': {
            content: '""',
            position: 'absolute',
            top: -touchReach,
            bottom: -touchReach,
            width: touchWidth,
            ...(next ? { left: 0 } : { right: -6 }),
          },
        },
      }}
    >
      <Icon sx={{ fontSize: 22 }} />
    </ButtonBase>
  );
};

type PlacesWordProps = {
  on: boolean;
  found: boolean;
  seeking: boolean;
  leaving: boolean;
};

const PlacesWord: FC<PlacesWordProps> = (props) => {
  const { on, found, seeking, leaving } = props;
  const { t } = useTranslation();
  const recording = useEngineStore(isRecording);
  const done = useEngineStore(isNothingToSingAgain);

  return (
    <ButtonBase
      aria-pressed={on}
      aria-busy={seeking}
      title={t('pages.project.places.hint')}
      disabled={recording || seeking || leaving}
      onClick={() => {
        if (on) {
          engine.player.closePlaces();
        } else {
          openPlaces();
        }
      }}
      sx={(theme) => ({
        position: 'relative',
        gap: 0.5,
        ...(on ? { minWidth: wordWidth } : { pl: 1, pr: 1.5 }),
        borderRadius: 1,
        fontFamily: theme.typography.fontFamily,
        fontSize: '0.75rem',
        fontWeight: 600,
        lineHeight: 1,
        whiteSpace: 'nowrap',
        '&.Mui-disabled': {
          color: recording ? alpha(theme.palette.common.white, 0.5) : undefined,
        },
        '@media (any-pointer: coarse)': {
          '&::after': {
            content: '""',
            position: 'absolute',
            inset: `-${touchReach}px ${on ? 0 : -2}px`,
          },
        },
      })}
    >
      {seeking && (
        <CircularProgress
          aria-hidden
          disableShrink
          color='inherit'
          size={14}
          thickness={6}
          sx={{
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        />
      )}
      {!on && !seeking && <PlaceOutlinedIcon sx={{ fontSize: 14 }} />}
      {t('pages.project.places.name')}
      {!found && !seeking && done && (
        <CheckRoundedIcon sx={{ fontSize: 16, color: 'success.main' }} />
      )}
    </ButtonBase>
  );
};

export const PlacesButton: FC = () => {
  const keepFromGestures = useKeepFromGestures();
  const found = useEngineStore((state) => Boolean(state.places?.length));
  const sought = useEngineStore((state) => state.placesSought);
  const on = useEngineStore((state) => state.placeWalk !== undefined);
  const change = useProjectStore((state) => state.placesChange);
  const setChange = useProjectStore((state) => state.setPlacesChange);

  const leaving = !on && !found && !sought;
  if (leaving && !change) {
    return undefined;
  }

  const seeking = sought && !on;
  const endChange = () => {
    setChange(undefined);
  };

  return (
    <Box
      ref={keepFromGestures}
      onAnimationEnd={(event) => {
        if (leaving && event.target === event.currentTarget) {
          endChange();
        }
      }}
      sx={(theme) => ({
        position: 'relative',
        display: 'flex',
        flexShrink: 0,
        height: pictureLabelHeight,
        borderRadius: 1,
        bgcolor: 'background.default',
        color: on ? 'primary.main' : 'text.primary',
        ...(on && {
          backgroundImage: `linear-gradient(${alpha(theme.palette.primary.main, 0.16)} 0 0)`,
        }),
        animation: leaving
          ? `${leave} 0.4s 1.15s ease-in forwards`
          : `${come} 0.25s ease-out`,
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      })}
    >
      {on && <PlacesArrow step={-1} />}
      <PlacesWord on={on} found={found} seeking={seeking} leaving={leaving} />
      {on && <PlacesArrow step={1} />}
      {change && <PlacesGlint fresh={change === 'first'} onEnd={endChange} />}
    </Box>
  );
};
