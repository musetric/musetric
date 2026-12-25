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
import { getChangeWords, getPlaceWords } from './placeWords.js';

export type PlacesSyncProps = {
  projectId: number;
};

export const PlacesSync: FC<PlacesSyncProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const lead = useQuery(endpoints.leadPitch.get(projectId)).data?.line;
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const count = useEngineStore((state) => state.places?.length ?? 0);
  const openedPlace = useProjectStore((state) => state.openedPlace);
  const change = useProjectStore((state) => state.placesChange);
  const sought = useEngineStore((state) => state.placesSought);
  const news = openedPlace ?? change ?? sought;
  const [said, setSaid] = useState('');
  const [saidNews, setSaidNews] = useState(news);
  if (news !== saidNews) {
    setSaidNews(news);
    if (openedPlace) {
      const line = subtitle?.at(openedPlace.phraseIndex);
      setSaid(getPlaceWords(t, openedPlace, line));
    } else if (change) {
      setSaid(getChangeWords(t, change, count));
    } else if (sought) {
      setSaid(t('pages.project.places.sought'));
    } else if (saidNews === true) {
      setSaid(count > 0 ? t('pages.project.places.toSing', { count }) : '');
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
