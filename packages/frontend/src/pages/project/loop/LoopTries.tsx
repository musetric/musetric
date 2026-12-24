import { Stack, Typography } from '@mui/material';
import { isLoopFixed, type LoopTry, type LoopTryPhase } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEnginePosition } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { getBeatsToFrom } from './loopCountdown.js';
import { LoopFinishButton } from './LoopFinishButton.js';
import { formatLoopTime } from './loopRange.js';
import { LoopTakeSwitch } from './LoopTakeSwitch.js';

type LoopCaption = {
  phase: LoopTryPhase | undefined;
  beats: number | undefined;
  tries: LoopTry[];
  from: string;
  to: string;
};

const getLoopCaption = (
  t: TFunction,
  caption: LoopCaption,
): string | undefined => {
  const { phase, beats, tries, from, to } = caption;
  if (phase === 'armed') {
    return beats === undefined
      ? t('pages.project.loop.armed', { from })
      : t('pages.project.loop.armedBeats', { from, count: beats });
  }
  if (phase === 'writing') {
    const number = (tries.at(-1)?.number ?? 0) + 1;
    return t('pages.project.loop.writing', { number, to });
  }
  return undefined;
};

export const LoopTries: FC = () => {
  const { t } = useTranslation();
  const fixed = useEngineStore(isLoopFixed);
  const range = useEngineStore((state) => state.range);
  const tries = useEngineStore((state) => state.loopTries);
  const phase = useEngineStore((state) => state.loopTryPhase);
  const beats = useEnginePosition((frameIndex, state) =>
    state.loopTryPhase === 'armed'
      ? getBeatsToFrom(frameIndex, state, engine.opened.sampleRate)
      : undefined,
  );
  const leaving = useProjectStore((state) => state.loopLeaving);

  if (!fixed || !range) {
    return undefined;
  }

  const { sampleRate } = engine.opened;
  const from = formatLoopTime(range.fromFrame / sampleRate);
  const to = formatLoopTime(range.toFrame / sampleRate);
  const keeping = leaving?.phase === 'keeping';
  const failed = leaving?.phase === 'failed';
  const busy = keeping || phase !== undefined;
  const caption = failed
    ? t('pages.project.loop.insertFailed')
    : getLoopCaption(t, { phase, beats, tries, from, to });

  return (
    <Stack
      sx={{
        flexDirection: { xs: 'column', sm: 'row' },
        alignItems: { xs: 'stretch', sm: 'center' },
        rowGap: 1,
        columnGap: 3,
        px: { xs: 2, sm: 4 },
        py: { xs: 1, sm: 2 },
      }}
    >
      <LoopTakeSwitch disabled={keeping} deletable={!busy} />
      <Stack
        direction='row'
        sx={{ alignItems: 'center', gap: 2, flexGrow: 1, minWidth: 0 }}
      >
        <Typography
          variant='caption'
          noWrap
          sx={{
            flexGrow: 1,
            color: phase || failed ? 'error.light' : 'text.secondary',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {caption}
        </Typography>
        <LoopFinishButton disabled={busy} />
      </Stack>
    </Stack>
  );
};
