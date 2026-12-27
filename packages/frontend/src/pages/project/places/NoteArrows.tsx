import { Box } from '@mui/material';
import { isTryWriting } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useMemo, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { noteNamesWidth } from '../spectrogram/SpectrogramNoteScale/noteNamesWidth.js';
import { getArrowShape, isFar } from './noteArrowShape.js';

const fadeWidth = 14;
const inkWidth = 3.5;
const outlineWidth = 7.5;

export const NoteArrows: FC = () => {
  const ref = useRef<SVGSVGElement>(null);
  const range = useEngineStore((state) => state.range);
  const voice = useEngineStore((state) => state.judgedVoice);
  const writing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const arrows = useMemo(() => {
    if (!range || !voice) {
      return [];
    }
    const { sampleRate } = engine.opened;
    return voice.arrows.filter((arrow) => {
      const frame = arrow.tail.seconds * sampleRate;
      return frame >= range.fromFrame && frame <= range.toFrame;
    });
  }, [range, voice]);

  useEffect(() => {
    const element = ref.current;
    if (!element || arrows.length === 0) {
      return undefined;
    }
    let size = element.getBoundingClientRect();
    const render = () => {
      for (const [index, group] of [...element.children].entries()) {
        const { path, left } = getArrowShape(arrows[index], size);
        const shown = (left - noteNamesWidth) / fadeWidth;
        group.setAttribute('opacity', String(Math.min(1, Math.max(0, shown))));
        for (const line of group.children) {
          line.setAttribute('d', path);
        }
      }
    };
    render();
    const unsubscribes = [
      engine.store.subscribeState(render),
      engine.position.subscribe(render),
      engine.view.pitchAxis.subscribe(render),
      subscribeResizeObserver(element, () => {
        size = element.getBoundingClientRect();
        render();
      }),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [arrows]);

  return (
    <Box
      ref={ref}
      component='svg'
      aria-hidden
      sx={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        borderRadius: 2,
        overflow: 'hidden',
        pointerEvents: 'none',
        visibility: writing ? 'hidden' : undefined,
        '& path': {
          fill: 'none',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
      }}
    >
      {arrows.map((arrow) => (
        <g key={`${arrow.tail.seconds}-${arrow.turn}`} data-turn={arrow.turn}>
          <path stroke='#15171a' strokeWidth={outlineWidth} />
          <Box
            component='path'
            sx={(theme) => ({
              stroke: isFar(arrow, voice?.stretches ?? [])
                ? theme.palette.error.main
                : theme.palette.warning.main,
              strokeWidth: inkWidth,
            })}
          />
        </g>
      ))}
    </Box>
  );
};
