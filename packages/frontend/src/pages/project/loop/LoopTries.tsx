import { Stack, Typography } from '@mui/material';
import { isLoopFixed, type LoopTry, type LoopTryPhase } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { LoopFinishButton } from './LoopFinishButton.js';
import { formatLoopTime } from './loopRange.js';
import { LoopTakeSwitch } from './LoopTakeSwitch.js';

type LoopCaption = {
  phase: LoopTryPhase | undefined;
  tries: LoopTry[];
  to: string;
};

const getLoopCaption = (
  t: TFunction,
  caption: LoopCaption,
): string | undefined => {
  const { phase, tries, to } = caption;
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
  const leaving = useProjectStore((state) => state.loopLeaving);
  const calibrating = useProjectStore(
    (state) => state.voiceCalibrationPrompt !== undefined,
  );

  if (!fixed || !range || calibrating) {
    return undefined;
  }

  const to = formatLoopTime(range.toFrame / engine.opened.sampleRate);
  const keeping = leaving?.phase === 'keeping';
  const failed = leaving?.phase === 'failed';
  const busy = keeping || phase !== undefined;
  const caption = failed
    ? t('pages.project.loop.insertFailed')
    : getLoopCaption(t, { phase, tries, to });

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
