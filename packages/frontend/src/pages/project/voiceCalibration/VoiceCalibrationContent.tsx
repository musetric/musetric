import { type api } from '@musetric/api';
import { heardBlockSeconds, isPlaying } from '@musetric/engine';
import { type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { CalibrationSongLine } from '../calibration/CalibrationSongLine.js';
import { HandleFrame } from '../calibration/HandleFrame.js';
import { HandleSentence } from '../calibration/HandleSentence.js';
import { GainHandle } from './GainHandle.js';
import { type LitWords } from './pieceLines.js';
import { PieceWords } from './PieceWords.js';
import { useVoiceActions, type VoiceFinish } from './useVoiceActions.js';
import { useVoicePhase, type VoicePhase } from './useVoicePhase.js';
import { type VoiceCalibration } from './voiceCalibration.js';
import { type VoiceCalibrationState } from './voiceCalibrationState.js';
import { getVoiceHandle } from './voiceHandle.js';
import { VoicePicture } from './VoicePicture.js';
import { describeRefusal, describeVoice } from './voiceWords.js';

const getLitWords = (
  phase: VoicePhase,
  playsBack: boolean,
  writing: boolean,
): LitWords => {
  if (phase === 'counting') {
    return 'count';
  }
  return (phase === 'open' ? playsBack : writing) ? 'piece' : 'none';
};

type VoicePieceProps = {
  calibration: VoiceCalibration;
  state: VoiceCalibrationState & Required<Pick<VoiceCalibrationState, 'piece'>>;
  subtitle: api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  finish: VoiceFinish;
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
  const words = voiceLevel.refused
    ? describeRefusal(t)
    : describeVoice(t, state, {
        phase,
        handle,
        heardSeconds: (live?.lufs.length ?? 0) * heardBlockSeconds,
        onSpeaker,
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
  const lit = getLitWords(phase, playing || heard !== undefined, writing);
  const onChoose = open ? calibration.choose : undefined;
  const songWords = useMemo(
    () => (
      <PieceWords
        subtitle={subtitle}
        piece={piece}
        lit={lit}
        onChoose={onChoose}
      />
    ),
    [subtitle, piece, lit, onChoose],
  );

  return (
    <HandleFrame
      actions={actions}
      handle={
        <GainHandle
          handle={handle}
          markLabel={t('pages.project.voiceCalibration.number.singer')}
          good={words.tone === 'good'}
          onTurn={calibration.turn}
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
          live={live}
        />
      }
      words={songWords}
      songLine={
        <>
          <HandleSentence words={words} />
          <CalibrationSongLine
            piece={{ ...piece, toSeconds: heard?.toSeconds ?? piece.toSeconds }}
            playing={playing || !open}
            writing={writing}
            onPlay={open ? calibration.play : calibration.stop}
            onChoose={calibration.choose}
          />
        </>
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
