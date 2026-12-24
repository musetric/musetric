import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import RepeatRoundedIcon from '@mui/icons-material/RepeatRounded';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { Box, Button, type SxProps, type Theme } from '@mui/material';
import { type api } from '@musetric/api';
import { type Place } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { canStartPlayback } from '../buttons/playback.js';
import { isLoopAvailable } from '../loop/loopActions.js';
import { listenToPlace, singPlaceAgain } from './placeActions.js';

const buttonSx: SxProps<Theme> = {
  minWidth: 0,
  px: 2,
  fontSize: '0.875rem',
  whiteSpace: 'nowrap',
};

export type PlaceButtonsProps = {
  place: Place;
  subtitle: readonly api.subtitle.Segment[];
};

export const PlaceButtons: FC<PlaceButtonsProps> = (props) => {
  const { place, subtitle } = props;
  const { t } = useTranslation();
  const listening = useEngineStore((state) => state.solo !== undefined);
  const canListen = useEngineStore(canStartPlayback);
  const canLoop = useEngineStore(isLoopAvailable);

  const listen = t('pages.project.places.listen');
  const stop = t('pages.project.places.stop');
  const word = (text: string, shown: boolean) => (
    <Box
      component='span'
      sx={{ gridArea: '1 / 1', visibility: shown ? 'visible' : 'hidden' }}
    >
      {text}
    </Box>
  );

  return (
    <>
      <Button
        color='inherit'
        startIcon={listening ? <StopRoundedIcon /> : <PlayArrowRoundedIcon />}
        aria-label={listening ? stop : listen}
        disabled={!canListen}
        onClick={() => {
          if (listening) {
            void engine.player.stop();
          } else {
            listenToPlace();
          }
        }}
        sx={buttonSx}
      >
        <Box component='span' sx={{ display: 'grid', textAlign: 'left' }}>
          {word(listen, !listening)}
          {word(stop, listening)}
        </Box>
      </Button>
      <Button
        color='inherit'
        startIcon={<RepeatRoundedIcon />}
        disabled={!canLoop}
        onClick={() => {
          void singPlaceAgain(place, subtitle);
        }}
        sx={buttonSx}
      >
        {t('pages.project.places.sing.again')}
      </Button>
    </>
  );
};
