import { Box, Fade } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { type FC, useMemo, useState } from 'react';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { CountPlate, type CountPlateProps } from '../count/CountPlate.js';
import { useProjectStore } from '../store.js';
import { getLoopRunUp, getLoopWords } from './loopTryPlan.js';

export const useLoopCount = (): CountPlateProps | undefined => {
  const { projectId } = routes.project.useAssertMatch();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const subtitle = subtitleQuery.data;
  const range = useEngineStore((state) => state.range);
  const metronomeBeats = useEngineStore((state) => state.metronomeBeats);
  const tempoRatio = useEngineStore((state) => state.tempoRatio);
  const lyricsOpen = useProjectStore((state) => state.detailsView === 'text');
  const { sampleRate } = engine.opened;

  const count = useMemo(() => {
    const song = {
      subtitle: subtitle ?? [],
      range,
      metronomeBeats,
      tempoRatio,
      sampleRate,
    };
    const runUp = getLoopRunUp(song);
    return runUp && { runUp, words: lyricsOpen ? '' : getLoopWords(song) };
  }, [subtitle, range, metronomeBeats, tempoRatio, lyricsOpen, sampleRate]);

  const phase = useEngineStore((state) => state.loopTryPhase);
  const early = useEngineClock(
    (clock) => count !== undefined && clock < count.runUp.singAt * sampleRate,
  );
  const [begun, setBegun] = useState(false);
  if (begun ? phase !== 'writing' : phase === 'writing' && !early) {
    setBegun(!begun);
  }
  return phase !== undefined && early && !begun ? count : undefined;
};

const plateSx = {
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
} as const;

export type LoopCountOnPictureProps = {
  count: CountPlateProps | undefined;
};

export const LoopCountOnPicture: FC<LoopCountOnPictureProps> = (props) => {
  const { count } = props;

  return (
    <Fade in={count !== undefined} timeout={200} unmountOnExit>
      <Box
        data-control=''
        onPointerDown={() => {
          void engine.player.takeBackTry();
        }}
        sx={{
          ...plateSx,
          position: 'absolute',
          inset: 0,
          zIndex: 2,
          backgroundColor: 'rgba(0, 0, 0, 0.6)',
          touchAction: 'none',
        }}
      >
        {count && <CountPlate {...count} />}
      </Box>
    </Fade>
  );
};

export const LoopCountOverMicrophone: FC = () => {
  const count = useLoopCount();
  const pictureOpen = useProjectStore((state) => state.spectrogramOpen);

  if (!count || pictureOpen) {
    return undefined;
  }

  return (
    <Box
      sx={{
        ...plateSx,
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: '100%',
        mb: 2,
        zIndex: 2,
        pointerEvents: 'none',
      }}
    >
      <CountPlate {...count} />
    </Box>
  );
};
