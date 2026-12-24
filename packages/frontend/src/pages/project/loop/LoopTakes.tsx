import {
  Box,
  Stack,
  ToggleButton,
  Tooltip,
  useMediaQuery,
} from '@mui/material';
import { alpha, keyframes, type Theme } from '@mui/material/styles';
import { type EngineState, type LoopTry } from '@musetric/engine';
import {
  type FC,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { subscribeEnginePosition } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useSingleRow } from '../player/singleRow.js';
import { pickTry } from './loopActions.js';
import { getTryName } from './loopTryName.js';

const playedVariable = '--loop-played';

const blink = keyframes`
  to { opacity: 0.35; }
`;

const outline = (theme: Theme) =>
  `1px solid ${alpha(theme.palette.text.primary, 0.28)}`;

const groupSx = (theme: Theme) => ({
  minWidth: 0,
  overflowX: 'auto',
  scrollbarWidth: 'none',
  border: outline(theme),
  borderRadius: 2.5,
  '&[data-crowded]': {
    maskImage:
      'linear-gradient(90deg, transparent, #000 14px calc(100% - 14px), transparent)',
  },
  '& > :not(:last-child)': { borderRight: outline(theme) },
});

const cellSx = {
  flexShrink: 0,
  boxSizing: 'border-box',
  height: 38,
  minWidth: 0,
  p: 0,
  border: 0,
  borderRadius: 0,
  textTransform: 'none',
  fontSize: 15,
  fontWeight: 500,
  whiteSpace: 'nowrap',
} as const;

const fill = (color: string, played: number, rest: number) =>
  `linear-gradient(90deg, ${alpha(color, played)} var(${playedVariable}), ${alpha(color, rest)} 0)`;

type Tone = { color: string; selected: number; played: number; rest: number };

const getTone = (theme: Theme, isTry: boolean): Tone =>
  isTry
    ? {
        color: theme.palette.primary.main,
        selected: 0.24,
        played: 0.42,
        rest: 0.18,
      }
    : {
        color: theme.palette.text.primary,
        selected: 0.16,
        played: 0.34,
        rest: 0.14,
      };

const takeSx = (isTry: boolean, filled: boolean) => (theme: Theme) => {
  const tone = getTone(theme, isTry);
  return {
    color: alpha(theme.palette.text.primary, 0.85),
    '&.Mui-selected, &.Mui-selected:hover': {
      fontWeight: 700,
      color: isTry ? 'primary.main' : 'text.primary',
      background: filled
        ? fill(tone.color, tone.played, tone.rest)
        : alpha(tone.color, tone.selected),
    },
  };
};

const getPlayed = (frame: number, state: EngineState): string => {
  const { range } = state;
  const share = range
    ? (frame - range.fromFrame) / (range.toFrame - range.fromFrame)
    : 0;
  return `${(Math.min(1, Math.max(0, share)) * 100).toFixed(1)}%`;
};

const usePlayedShare = (ref: RefObject<HTMLElement | null>) => {
  useEffect(() => {
    const write = (played: string) => {
      ref.current?.style.setProperty(playedVariable, played);
    };
    write(getPlayed(engine.position.read(), engine.store.get()));
    return subscribeEnginePosition(getPlayed, write);
  }, [ref]);
};

const useShownInSight = (ref: RefObject<HTMLElement | null>, shown: string) => {
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) {
      return;
    }
    group.toggleAttribute(
      'data-crowded',
      group.scrollWidth > group.clientWidth + 1,
    );
    const one = group.querySelector<HTMLElement>('[data-shown]');
    if (one) {
      const from = one.getBoundingClientRect().left;
      const middle = from - group.getBoundingClientRect().left;
      group.scrollLeft += middle + one.clientWidth / 2 - group.clientWidth / 2;
    }
  }, [ref, shown]);
};

export type LoopTakesProps = {
  disabled: boolean;
};

export const LoopTakes: FC<LoopTakesProps> = (props) => {
  const { disabled } = props;
  const { t } = useTranslation();
  const singleRow = useSingleRow();
  const fullNames = useMediaQuery((theme) => theme.breakpoints.up('md'));
  const tries = useEngineStore((state) => state.loopTries);
  const selectedTryId = useEngineStore((state) => state.loopSelectedTryId);
  const phase = useEngineStore((state) => state.loopTryPhase);
  const ref = useRef<HTMLDivElement>(null);
  usePlayedShare(ref);
  useShownInSight(ref, `${tries.length} ${selectedTryId} ${phase}`);

  const writing = phase === 'writing';
  const nextNumber = (tries.at(-1)?.number ?? 0) + 1;
  const originalWidth = singleRow ? { xs: 82, md: 96 } : 66;
  const tryWidth = singleRow ? { xs: 38, md: 72 } : 34;
  const getLabel = (number: number): string =>
    fullNames ? t('pages.project.loop.try', { number }) : String(number);
  const isShown = (id: string | undefined) =>
    phase === undefined && id === selectedTryId ? '' : undefined;

  const renderTry = (item: LoopTry) => {
    const name = getTryName(t, item);
    return (
      <Tooltip key={item.id} title={item.tempoRatio === 1 ? '' : name}>
        <ToggleButton
          value={item.id}
          selected={item.id === selectedTryId}
          disabled={disabled}
          aria-label={name}
          data-shown={isShown(item.id)}
          onClick={() => {
            void pickTry(item.number);
          }}
          sx={[
            cellSx,
            { width: tryWidth },
            takeSx(true, !singleRow && !writing),
          ]}
        >
          {getLabel(item.number)}
        </ToggleButton>
      </Tooltip>
    );
  };

  return (
    <Stack
      ref={ref}
      direction='row'
      role='group'
      aria-label={t('pages.project.loop.takes')}
      sx={groupSx}
    >
      <ToggleButton
        value='original'
        selected={selectedTryId === undefined}
        disabled={disabled}
        data-shown={isShown(undefined)}
        onClick={() => {
          void pickTry(undefined);
        }}
        sx={[
          cellSx,
          { width: originalWidth },
          takeSx(false, !singleRow && !writing),
        ]}
      >
        {t('pages.project.loop.original')}
      </ToggleButton>
      {tries.map(renderTry)}
      {phase && (
        <Stack
          direction='row'
          data-shown=''
          aria-label={t('pages.project.loop.try', { number: nextNumber })}
          sx={[
            cellSx,
            (theme) => ({
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1.25,
              width: tries.length === 0 ? 82 : tryWidth,
              color: 'error.light',
              background:
                writing && !singleRow
                  ? fill(theme.palette.error.main, 0.5, 0.16)
                  : undefined,
            }),
          ]}
        >
          <Box
            sx={(theme) => ({
              flexShrink: 0,
              boxSizing: 'border-box',
              width: 9,
              height: 9,
              borderRadius: '50%',
              border: `2px solid ${theme.palette.error.main}`,
              ...(writing && {
                bgcolor: 'error.main',
                animation: `${blink} 1s ease-in-out infinite alternate`,
              }),
            })}
          />
          {tries.length === 0
            ? t('pages.project.loop.try', { number: nextNumber })
            : getLabel(nextNumber)}
        </Stack>
      )}
    </Stack>
  );
};
