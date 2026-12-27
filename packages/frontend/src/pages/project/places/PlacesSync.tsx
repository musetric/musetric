import { Box } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import {
  getSubtitleSegmentEndTime,
  getSubtitleSegmentStartTime,
} from '../subtitle/subtitleTiming.js';
import { followPlaces } from './followPlaces.js';
import { getPlaceWords } from './placeWords.js';

export type PlacesSyncProps = {
  projectId: number;
};

export const PlacesSync: FC<PlacesSyncProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const lead = useQuery(endpoints.leadPitch.get(projectId)).data?.line;
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const found = useEngineStore((state) => Boolean(state.places?.length));
  const place = useEngineStore((state) =>
    state.placeWalk?.here
      ? state.placeWalk.visited[state.placeWalk.at]
      : undefined,
  );
  const change = useProjectStore((state) => state.placesChange);
  const sought = useEngineStore((state) => state.placesSought);
  const news = place ?? change ?? sought;
  const [said, setSaid] = useState('');
  const [saidNews, setSaidNews] = useState(news);
  if (news !== saidNews) {
    setSaidNews(news);
    if (place) {
      setSaid(getPlaceWords(t, place, subtitle?.at(place.phraseIndex)));
    } else if (change) {
      setSaid(
        change === 'none'
          ? t('pages.project.places.none')
          : t('pages.project.places.found'),
      );
    } else if (sought) {
      setSaid(t('pages.project.places.sought'));
    } else if (saidNews === true) {
      setSaid(found ? t('pages.project.places.found') : '');
    }
  }

  useEffect(() => followPlaces(), []);

  useEffect(
    () =>
      lead &&
      subtitle &&
      engine.places.follow({
        lead: Float32Array.from(lead),
        phrases: subtitle.map((line) => ({
          start: getSubtitleSegmentStartTime(line),
          end: getSubtitleSegmentEndTime(line),
        })),
        words: subtitle.flatMap((line) => line.words),
      }),
    [lead, subtitle],
  );

  return (
    <Box
      role='status'
      sx={{
        position: 'absolute',
        width: '1px',
        height: '1px',
        overflow: 'hidden',
        clipPath: 'inset(50%)',
        whiteSpace: 'nowrap',
      }}
    >
      {said}
    </Box>
  );
};
