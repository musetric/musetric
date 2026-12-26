import { type api } from '@musetric/api';
import { heardBlockSeconds, isPlaying } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationAction } from '../calibration/CalibrationFrame.js';
import { CalibrationHandle } from '../calibration/CalibrationHandle.js';
import { CalibrationSongLine } from '../calibration/CalibrationSongLine.js';
import { HandleFrame } from '../calibration/HandleFrame.js';
import { PieceWords } from './PieceWords.js';
import { useVoiceActions } from './useVoiceActions.js';
import { useVoicePhase } from './useVoicePhase.js';
import { useVoiceSlider } from './useVoiceSlider.js';
import { type VoiceCalibration } from './voiceCalibration.js';
import { type VoiceCalibrationState } from './voiceCalibrationState.js';
import { getVoiceHandle } from './voiceHandle.js';
import { VoicePicture } from './VoicePicture.js';
import { describeRefusal, describeVoice } from './voiceWords.js';

type VoicePieceProps = {
  calibration: VoiceCalibration;
  state: VoiceCalibrationState & Required<Pick<VoiceCalibrationState, 'piece'>>;
  subtitle: api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  finish: Required<CalibrationAction>;
};

const VoicePiece: FC<VoicePieceProps> = (props) => {
  const { calibration, state, subtitle, lead, songGainDb, finish } = props;
  const { piece, heard, missed, hand } = state;
  const { t } = useTranslation();
  const voiceLevel = useEngineStore((song) => song.voiceLevel);
  const playing = useEngineStore(isPlaying);
  const phase = useVoicePhase(state);
  const open = phase === 'open';
  const onSpeaker = voiceLevel.songReachesMicrophone;
  const live = useEngineStore((song) =>
    !onSpeaker && (phase === 'singing' || phase === 'measuring')
      ? song.loopTryLoudness
      : undefined,
  );
  const writing = live !== undefined || (onSpeaker && phase === 'singing');
  const handle = getVoiceHandle(state, voiceLevel);
  const slider = useVoiceSlider({
    handle,
    markLabel: t('pages.project.voiceCalibration.number.singer'),
    onTurn: calibration.turn,
  });
  const actions = useVoiceActions(
    {
      running: !open,
      missed: missed !== undefined,
      again: heard !== undefined || missed !== undefined,
      turned: hand !== undefined,
      sing: () => {
        void calibration.sing();
      },
      stop: calibration.stop,
      keep: calibration.keep,
    },
    finish,
  );

  return (
    <HandleFrame
      {...actions}
      handle={
        <CalibrationHandle
          words={
            voiceLevel.refused
              ? describeRefusal(t)
              : describeVoice(t, state, {
                  phase,
                  handle,
                  heardSeconds: (live?.lufs.length ?? 0) * heardBlockSeconds,
                  onSpeaker,
                })
          }
          slider={slider}
        />
      }
      picture={
        <VoicePicture
          calibration={calibration}
          state={state}
          piece={piece}
          lead={lead}
          songGainDb={songGainDb}
          handle={handle}
          counting={phase === 'counting'}
          writing={writing}
          live={live}
        />
      }
      words={
        <PieceWords
          subtitle={subtitle}
          piece={piece}
          lit={open ? playing || heard !== undefined : writing}
          onChoose={open ? calibration.choose : undefined}
        />
      }
      songLine={
        <CalibrationSongLine
          piece={{ ...piece, toSeconds: heard?.toSeconds ?? piece.toSeconds }}
          playing={playing || !open}
          writing={writing}
          onPlay={open ? calibration.play : calibration.stop}
          onChoose={calibration.choose}
        />
      }
    />
  );
};

export type VoiceCalibrationContentProps = Omit<VoicePieceProps, 'state'>;

export const VoiceCalibrationContent: FC<VoiceCalibrationContentProps> = (
  props,
) => {
  const { calibration } = props;
  const state = useStore(calibration.store);
  const { piece } = state;
  return piece && <VoicePiece {...props} state={{ ...state, piece }} />;
};
