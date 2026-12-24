import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { Box, IconButton, Paper, Stack, Typography } from '@mui/material';
import { type Place } from '@musetric/engine';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { loadAboutPlacesRead, saveAboutPlacesRead } from './aboutPlaces.js';
import { closePlace, stepPlace } from './placeActions.js';
import { PlaceButtons } from './PlaceButtons.js';
import { getPlaceSeen, getPlaceTitle, quotePlace } from './placeWords.js';

export type PlaceCardProps = {
  place: Place;
};

export const PlaceCard: FC<PlaceCardProps> = (props) => {
  const { place } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const places = useEngineStore((state) => state.places) ?? [];
  const [aboutOpen, setAboutOpen] = useState(() => !loadAboutPlacesRead());

  useEffect(() => {
    saveAboutPlacesRead();
  }, []);

  const title = getPlaceTitle(t, place);
  const line = subtitleQuery.data?.at(place.phraseIndex);

  return (
    <Paper
      role='dialog'
      aria-label={title}
      elevation={8}
      sx={{
        flexGrow: 1,
        overflowY: 'auto',
        borderRadius: 2,
        pl: 3,
        pr: 1,
        py: 1,
      }}
    >
      <Stack direction='row' sx={{ alignItems: 'center', minHeight: '2.6rem' }}>
        <Typography
          sx={{ flexGrow: 1, minWidth: 0, fontWeight: 500, lineHeight: 1.3 }}
        >
          {title}
        </Typography>
        {places.length > 1 && (
          <>
            <IconButton
              size='small'
              aria-label={t('pages.project.places.previous')}
              onClick={() => {
                stepPlace(-1);
              }}
            >
              <ChevronLeftRoundedIcon fontSize='small' />
            </IconButton>
            <Typography
              sx={{
                minWidth: 28,
                color: 'text.secondary',
                fontSize: '0.8125rem',
                textAlign: 'center',
                whiteSpace: 'nowrap',
              }}
            >
              {t('pages.project.places.position', {
                number: places.indexOf(place) + 1,
                total: places.length,
              })}
            </Typography>
            <IconButton
              size='small'
              aria-label={t('pages.project.places.next')}
              onClick={() => {
                stepPlace(1);
              }}
            >
              <ChevronRightRoundedIcon fontSize='small' />
            </IconButton>
          </>
        )}
        <IconButton
          size='small'
          aria-label={t('pages.project.places.close')}
          onClick={closePlace}
        >
          <CloseRoundedIcon fontSize='small' />
        </IconButton>
      </Stack>
      <Typography
        variant='body2'
        sx={{ minHeight: 40, pr: 2, color: 'text.secondary' }}
      >
        <Box component='b' sx={{ color: 'text.primary', fontWeight: 500 }}>
          {quotePlace(place, line)}
        </Box>
        {`: ${getPlaceSeen(t, place)}`}
      </Typography>
      <Stack
        direction='row'
        sx={{
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          ml: -1,
        }}
      >
        <PlaceButtons place={place} subtitle={subtitleQuery.data ?? []} />
        <IconButton
          size='small'
          aria-label={t('pages.project.places.about.name')}
          aria-expanded={aboutOpen}
          onClick={() => {
            setAboutOpen(!aboutOpen);
          }}
        >
          <InfoOutlinedIcon fontSize='small' />
        </IconButton>
      </Stack>
      {aboutOpen && (
        <Typography
          sx={{
            pt: 1,
            pr: 2,
            pb: 2,
            color: 'text.secondary',
            fontSize: '0.8125rem',
          }}
        >
          {t('pages.project.places.about.words')}
        </Typography>
      )}
    </Paper>
  );
};
