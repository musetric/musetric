import { gainOfDb, type SongPiece } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type HeardPiece } from './heardPiece.js';

const mostOverSingerDb = 12;

export type VoiceName = 'singer' | 'you';

export type VoiceListening = VoiceName | 'both';

export const isHeard = (listening: VoiceListening, name: VoiceName): boolean =>
  listening === 'both' || listening === name;

export const pressSpeaker = (
  listening: VoiceListening,
  name: VoiceName,
): VoiceListening => {
  if (!isHeard(listening, name)) {
    return 'both';
  }
  return name === 'you' ? 'singer' : 'you';
};

const readRaisedDb = (heard: HeardPiece): number => {
  const { gainDb, singerGainDb = gainDb } = engine.store.get().voiceLevel;
  return Math.min(gainDb, singerGainDb + mostOverSingerDb) - heard.gainDb;
};

export const mixPiece = (
  listening: VoiceListening,
  heard: HeardPiece | undefined,
): void => {
  const voice = heard ? gainOfDb(readRaisedDb(heard)) : 1;
  engine.player.setTrackVolume('instrumental', 1);
  engine.player.setTrackVolume('backing', 1);
  engine.player.setTrackVolume('lead', isHeard(listening, 'singer') ? 1 : 0);
  engine.player.setTrackVolume(
    'recording',
    isHeard(listening, 'you') ? voice : 0,
  );
};

export const placePiece = (
  piece: SongPiece,
  toSeconds = piece.toSeconds,
): void => {
  const { sampleRate } = engine.opened;
  const fromFrame = Math.round(piece.fromSeconds * sampleRate);
  const toFrame = Math.round(toSeconds * sampleRate);
  engine.player.setRange({ fromFrame, toFrame });
  engine.player.seek(fromFrame, 'player');
};
