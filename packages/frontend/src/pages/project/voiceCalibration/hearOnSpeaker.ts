import { type api } from '@musetric/api';
import { isPlaying, quietRoomDb, type SongPiece } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { getRunUpStart, type RunUp } from '../count/runUp.js';
import { type Room } from './voiceCalibrationState.js';
import { waitSeconds } from './waitSeconds.js';

const leastWaitSeconds = 0.02;

export const moveToSilence = (piece: SongPiece): RunUp => {
  const to = piece.fromSeconds;
  const from = getRunUpStart(to, 1);
  const fromFrame = Math.round(from * engine.opened.sampleRate);
  if (isPlaying(engine.store.get())) {
    void engine.player.stop();
  }
  engine.player.setRange(undefined);
  engine.player.moveTo(fromFrame, 'player');
  return { from, to };
};

const secondsTo = (seconds: number) =>
  seconds - engine.position.readClock() / engine.opened.sampleRate;

const waitForSong = async (seconds: number, signal: AbortSignal) => {
  while (secondsTo(seconds) > 0 && !signal.aborted) {
    await waitSeconds(Math.max(leastWaitSeconds, secondsTo(seconds)), signal);
  }
};

export type SpeakerSinging = {
  lead: api.leadLoudness.get.Response;
  piece: SongPiece;
  stopping: AbortController;
  isWanted: () => boolean;
  onSung: () => void;
};

const playThrough = async (
  singing: SpeakerSinging,
  onSing: () => void,
): Promise<boolean> => {
  const { piece, stopping } = singing;
  const { signal } = stopping;
  const isStopped = () => signal.aborted;
  if (isStopped()) {
    return false;
  }
  const unwatch = engine.store.subscribe(isPlaying, (playing) => {
    if (!playing) {
      stopping.abort();
    }
  });
  try {
    await engine.player.play();
    await waitForSong(piece.fromSeconds, signal);
    if (isStopped()) {
      return false;
    }
    onSing();
    await waitForSong(piece.toSeconds, signal);
    return true;
  } finally {
    unwatch();
    await engine.player.stop();
  }
};

export type HeardOnSpeaker = { missed?: 'short' | 'failed' } | { room: Room };

const hear = async (singing: SpeakerSinging): Promise<HeardOnSpeaker> => {
  await engine.player.stop();
  const listening = await engine.voiceLevel.listen(singing.lead);
  let sung = false;
  try {
    sung = await playThrough(singing, listening.sing);
  } finally {
    if (!sung) {
      await listening.finish().catch(() => undefined);
    }
  }
  if (!sung) {
    return {};
  }
  singing.onSung();
  const measure = await listening.finish();
  if (measure.kind === 'short') {
    return { missed: 'short' };
  }
  return singing.isWanted() && listening.keep()
    ? { room: measure.overFloorDb < quietRoomDb ? 'loud' : 'quiet' }
    : { missed: 'failed' };
};

export const hearOnSpeaker = async (
  singing: SpeakerSinging,
): Promise<HeardOnSpeaker> => {
  try {
    return await hear(singing);
  } catch (error) {
    console.error('The voice was not heard on the speaker', error);
    return { missed: 'failed' };
  }
};
