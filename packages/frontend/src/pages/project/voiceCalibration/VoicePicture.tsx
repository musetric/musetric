import { type api } from '@musetric/api';
import { type HeardRun, isPlaying, type SongPiece } from '@musetric/engine';
import { type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { SoundsPicture } from '../calibration/SoundsPicture.js';
import { CountPlate } from '../count/CountPlate.js';
import { useLoopRunUp } from '../loop/useLoopCount.js';
import { getSingerLevels, getSungLevels } from './drawPiece.js';
import { PiecePicture } from './PiecePicture.js';
import { isHeard } from './playPiece.js';
import { type VoiceCalibration } from './voiceCalibration.js';
import { type VoiceCalibrationState } from './voiceCalibrationState.js';
import { getBesideDb, type VoiceHandle } from './voiceHandle.js';

type SungVoice = {
  runs: readonly HeardRun[];
  gainDb: number;
};

const useSungVoice = (
  heard: VoiceCalibrationState['heard'],
  live: HeardRun | undefined,
): SungVoice | undefined => {
  const { gainDb } = useEngineStore((state) => state.voiceLevel);
  return useMemo(
    () => (live ? { runs: [live], gainDb } : heard),
    [live, heard, gainDb],
  );
};

export type VoicePictureProps = {
  calibration: VoiceCalibration;
  state: VoiceCalibrationState;
  piece: SongPiece;
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  handle: VoiceHandle;
  counting: boolean;
  writing: boolean;
  live: HeardRun | undefined;
};

export const VoicePicture: FC<VoicePictureProps> = (props) => {
  const { calibration, state, piece, lead, songGainDb } = props;
  const { handle, counting, writing, live } = props;
  const { step, heard, silence, listening } = state;
  const { t } = useTranslation();
  const playing = useEngineStore(isPlaying);
  const loopRunUp = useLoopRunUp();
  const runUp = counting && silence ? silence : loopRunUp;
  const sung = useSungVoice(step === 'open' ? heard : undefined, live);
  const { gainDb } = handle;
  const matched = step === 'open' && getBesideDb(handle) === 0;
  const singerHeard = isHeard(listening, 'singer');
  const voiceHeard = isHeard(listening, 'you');
  const singer = useMemo(
    () => getSingerLevels(lead, songGainDb),
    [lead, songGainDb],
  );
  const drawn = useMemo(
    () => ({
      piece: { from: piece.fromSeconds, to: piece.toSeconds },
      singer: { ...singer, heard: singerHeard },
      voice: sung && {
        ...getSungLevels(sung.runs),
        addedDb: gainDb - sung.gainDb,
        matched,
        heard: voiceHeard,
      },
      counting,
    }),
    [piece, singer, singerHeard, sung, gainDb, matched, voiceHeard, counting],
  );
  const shown = playing || heard ? 'playing' : undefined;

  return (
    <SoundsPicture
      sounds={[
        {
          name: t('pages.project.voiceCalibration.singer'),
          color: 'text.secondary',
          heard: singerHeard,
          onPress: counting
            ? undefined
            : () => {
                calibration.listen('singer');
              },
        },
        {
          name: t('pages.project.voiceCalibration.you'),
          color: 'primary.main',
          heard: voiceHeard,
          onPress: sung
            ? () => {
                calibration.listen('you');
              }
            : undefined,
        },
      ]}
    >
      <PiecePicture drawn={drawn} cursor={writing ? 'writing' : shown} />
      {runUp && <CountPlate runUp={runUp} />}
    </SoundsPicture>
  );
};
