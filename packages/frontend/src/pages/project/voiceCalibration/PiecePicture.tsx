import { Box } from '@mui/material';
import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { getRunUp } from '../count/runUp.js';
import { openWaveCanvas } from '../waves/waveBars.js';
import {
  type DrawnVoice,
  drawPieceTrack,
  drawPieceWaves,
  getSingerLevels,
  getSungLevels,
  type Span,
} from './drawPiece.js';
import { type HeardPiece, type SungPiece } from './heardPiece.js';
import { type VoiceScene } from './voiceScene.js';

const secondsBeforeLine = 1.4;
const secondsAfterLine = 2.1;
const secondsBesidePicked = 4;
const secondsAfterPiece = 0.6;

const useVoice = (
  scene: VoiceScene,
  sung: SungPiece | undefined,
  addedDb: number,
): DrawnVoice | undefined => {
  const live = useEngineStore((state) =>
    scene === 'sing' ? state.loopTryLoudness : undefined,
  );
  return useMemo(() => {
    const shown = live ? { runs: [live], gainDb: 0 } : sung;
    return (
      shown && {
        ...getSungLevels(shown.runs, shown.gainDb),
        addedDb,
        matched: scene === 'set',
        showsBroken: scene === 'broken',
      }
    );
  }, [live, sung, addedDb, scene]);
};

const useRoom = (piece: Span): Span => {
  const beats = useEngineStore((state) => state.metronomeBeats);
  const tempoRatio = useEngineStore((state) => state.tempoRatio);
  const { from, to } = piece;
  return useMemo(() => {
    const runUp = getRunUp({ beats, endsAt: from, tempoRatio });
    return { from: runUp.beats[0], to: to + secondsAfterPiece };
  }, [beats, tempoRatio, from, to]);
};

export type PiecePictureProps = {
  scene: VoiceScene;
  piece: SongPiece;
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  sung?: SungPiece;
  heard?: HeardPiece;
  loweredDb: number;
};

export const PiecePicture: FC<PiecePictureProps> = (props) => {
  const { scene, piece, lead, songGainDb, sung, heard, loweredDb } = props;
  const { t } = useTranslation();
  const ref = useRef<HTMLCanvasElement>(null);
  const singer = useMemo(
    () => getSingerLevels(lead, songGainDb),
    [lead, songGainDb],
  );
  const span = useMemo(
    () => ({ from: piece.fromSeconds, to: piece.toSeconds }),
    [piece],
  );
  const voice = useVoice(scene, sung, heard?.addedDb ?? loweredDb);
  const room = useRoom(span);
  const picking = scene === 'lines';

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return undefined;
    }
    const { sampleRate } = engine.opened;
    const brokenAt = voice?.showsBroken ? voice.broken.at(0) : undefined;

    const draw = () => {
      const canvas = openWaveCanvas(element);
      if (!canvas) {
        return;
      }
      const drawn = { piece: span, singer, voice };
      if (picking) {
        drawPieceWaves(canvas, drawn, {
          view: {
            from: span.from - secondsBesidePicked,
            to: span.to + secondsBesidePicked,
          },
        });
        return;
      }
      const line =
        voice && brokenAt !== undefined
          ? brokenAt * voice.blockSeconds
          : engine.position.readClock() / sampleRate;
      drawPieceWaves(canvas, drawn, {
        view: { from: line - secondsBeforeLine, to: line + secondsAfterLine },
        line,
      });
      drawPieceTrack(canvas, drawn, { room, line });
    };

    draw();
    element.addEventListener('contextrestored', draw);
    const unsubscribes = [
      subscribeResizeObserver(element, draw),
      engine.position.subscribe(draw),
    ];
    return () => {
      element.removeEventListener('contextrestored', draw);
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [singer, span, voice, room, picking]);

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
