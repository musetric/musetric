import { Box } from '@mui/material';
import { type api } from '@musetric/api';
import { type EngineState, isPlaying } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type LoopOverview } from '../loop/loopOverview.js';
import { type PieceSpan } from '../piece/pieceModel.js';
import {
  drawPieceWaves,
  getSingerLevels,
  getVoiceLevels,
} from './drawPieceWaves.js';
import { type HeardPiece, isAsLoud } from './heardPiece.js';
import { type VoiceListening } from './mixPiece.js';

const growMilliseconds = 1400;
const hushed = 0.22;

const easeInOut = (share: number) => (1 - Math.cos(Math.PI * share)) / 2;

export type PieceWavesProps = {
  overview: LoopOverview;
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  heard: HeardPiece | undefined;
  singing: boolean;
  listening: VoiceListening;
};

export const PieceWaves: FC<PieceWavesProps> = (props) => {
  const { overview, lead, songGainDb, heard, singing, listening } = props;
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  const leadDb = useEngineStore((state) => state.leadLoudnessDb ?? 0);
  const shownListening = heard ? listening : 'both';
  const heardAtRef = useRef<{ runs?: HeardPiece['runs']; at: number }>({
    at: 0,
  });

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      return undefined;
    }
    const { blockSeconds } = lead;
    const { sampleRate } = engine.opened;
    const singer = getSingerLevels(lead, songGainDb - leadDb);
    const readVoice = (state: EngineState) => {
      const { loopTryLoudness } = state;
      const sung = singing && loopTryLoudness ? [loopTryLoudness] : [];
      return heard
        ? getVoiceLevels(heard.runs, blockSeconds, -leadDb, heard.addedDb)
        : getVoiceLevels(sung, blockSeconds, -leadDb);
    };
    let voice = readVoice(engine.store.get());
    if (heardAtRef.current.runs !== heard?.runs) {
      heardAtRef.current = { runs: heard?.runs, at: performance.now() };
    }
    const { at } = heardAtRef.current;
    let frame: number | undefined = undefined;

    const toSeconds = (span: PieceSpan): PieceSpan => ({
      from: span.from / sampleRate,
      to: span.to / sampleRate,
    });

    const draw = () => {
      const piece = overview.getPiece();
      const { clientWidth, clientHeight } = canvas;
      if (!piece || clientWidth === 0) {
        return;
      }
      const passed = Math.min(1, (performance.now() - at) / growMilliseconds);
      const grown = easeInOut(Math.max(0, passed));
      drawPieceWaves(context, {
        width: clientWidth,
        height: clientHeight,
        view: toSeconds(overview.getView()),
        piece: toSeconds(piece),
        blockSeconds,
        singer,
        singerShade: shownListening === 'you' ? hushed : 1,
        voice,
        voiceShade: shownListening === 'singer' ? hushed : 1,
        voiceAddedDb: (heard?.addedDb ?? 0) * grown,
        matched: heard && isAsLoud(heard) ? grown : 0,
        cursor: isPlaying(engine.store.get())
          ? engine.position.read() / sampleRate
          : undefined,
      });
      if (heard && passed < 1 && frame === undefined) {
        frame = requestAnimationFrame(() => {
          frame = undefined;
          draw();
        });
      }
    };

    const fit = () => {
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw();
    };

    fit();
    const unsubscribes = [
      subscribeResizeObserver(canvas, fit),
      overview.subscribe(draw),
      engine.position.subscribe(draw),
      engine.store.subscribe(isPlaying, draw),
      engine.store.subscribe(
        (state) => state.loopTryLoudness,
        () => {
          voice = readVoice(engine.store.get());
          draw();
        },
      ),
    ];
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [overview, lead, songGainDb, leadDb, heard, singing, shownListening]);

  return (
    <Box
      ref={ref}
      component='canvas'
      role='img'
      aria-label={t('pages.project.voiceCalibration.waves')}
      sx={{ display: 'block', width: '100%', height: '100%' }}
    />
  );
};
