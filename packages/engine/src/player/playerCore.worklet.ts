import { type StemType, stemTypes } from '@musetric/audio/es';
import {
  applyPlayer,
  beginPlayerQuantum,
  dropPlayerPage,
  endPlayerQuantum,
  type InitOutput,
  openPlayer,
  playerChannels,
  playerChunkFrames,
  playerEvents,
  playerInput,
  playerInputChannels,
  playerOutput,
  playerPageInput,
  refillPlayer,
  reservePlayerPages,
  setMetronome,
  setMetronomeBeats,
  setPlayerRecordingVolume,
  setPlayerTakes,
  setPlayerTempo,
  setPlayerTrack,
  setPlayerTranspose,
  setPlayerVoice,
  setPlayerVolumes,
  takePlayerEvents,
} from '@musetric/dsp/stretch';
import { type EngineCommandMethods } from '../protocol.cross.js';
import {
  type PlayerPage,
  type PlayerPageKey,
  type PlayerStemLayout,
  type PlayerStemLayouts,
  type PlayerTakes,
  stemTracks,
} from './protocol.cross.js';

const createChannelViews = (
  buffer: ArrayBuffer,
  pointer: number,
  frameCount: number,
  channels: number,
): Float32Array[] =>
  Array.from(
    { length: channels },
    (_, channel) =>
      new Float32Array(
        buffer,
        pointer + channel * frameCount * Float32Array.BYTES_PER_ELEMENT,
        frameCount,
      ),
  );

const emptyLayout: PlayerStemLayout = { frameCount: 0, pageStarts: [] };

export type MetronomeMessage = Parameters<
  EngineCommandMethods['setMetronome']
>[0];

export type PlayerEvents = {
  words: Float64Array;
  start: number;
  end: number;
};

export type PlayerCore = {
  mount: (layouts: PlayerStemLayouts, takes: PlayerTakes) => void;
  release: () => void;
  setTakes: (takes: PlayerTakes) => void;
  put: (page: PlayerPage) => void;
  drop: (pages: PlayerPageKey[]) => void;
  setVolumes: (volumes: Partial<Record<StemType, number>>) => void;
  setTempoRatio: (tempoRatio: number) => void;
  setTransposeSemitones: (transposeSemitones: number) => void;
  setVoice: (voiceOctave: number, shifted: boolean) => void;
  setRecordingVolume: (volume: number) => void;
  setMetronome: (message: MetronomeMessage) => void;
  refill: () => void;
  apply: (at: number, command: number[]) => void;
  input: (input: Float32Array[] | undefined, frameCount: number) => number;
  begin: (at: number, frameCount: number, channels: number) => boolean;
  end: () => void;
  events: () => PlayerEvents;
  chunkFrames: number;
  play: (outputs: Float32Array[], frameCount: number) => void;
};

export const createPlayerCore = (
  stretch: InitOutput,
  sampleRate: number,
): PlayerCore => {
  const handle = openPlayer(sampleRate);
  const outputChannels = playerChannels();
  const inputChannels = playerInputChannels();
  let outputViews: Float32Array[] = [];
  let inputViews: Float32Array[] = [];
  let heap = new Float64Array(stretch.memory.buffer);
  const events: PlayerEvents = { words: heap, start: 0, end: 0 };
  let takeTracks: number[] = [];

  const viewOutput = (frameCount: number): Float32Array[] => {
    const pointer = playerOutput(handle);
    const first = outputViews.at(0);
    if (
      !first ||
      first.buffer !== stretch.memory.buffer ||
      first.byteOffset !== pointer ||
      first.length !== frameCount
    ) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows or a quantum changes its length
      outputViews = createChannelViews(
        stretch.memory.buffer,
        pointer,
        frameCount,
        outputChannels,
      );
    }
    return outputViews;
  };

  const viewInput = (frameCount: number): Float32Array[] => {
    const pointer = playerInput(handle, frameCount);
    const first = inputViews.at(0);
    if (
      !first ||
      first.buffer !== stretch.memory.buffer ||
      first.byteOffset !== pointer ||
      first.length !== frameCount
    ) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows or a quantum changes its length
      inputViews = createChannelViews(
        stretch.memory.buffer,
        pointer,
        frameCount,
        inputChannels,
      );
    }
    return inputViews;
  };

  const setTrack = (track: number, layout: PlayerStemLayout) => {
    setPlayerTrack(
      handle,
      track,
      layout.frameCount,
      Uint32Array.from(layout.pageStarts),
    );
  };

  const setTakes = (message: PlayerTakes) => {
    const tracks = message.takes.map((take) => take.track);
    for (const track of takeTracks.filter((held) => !tracks.includes(held))) {
      setTrack(track, emptyLayout);
    }
    takeTracks = tracks;
    for (const take of message.takes) {
      setTrack(take.track, take);
    }
    const pieces = message.takes
      .filter((take) => take.sounding)
      .flatMap((take) => [
        take.track,
        take.songStartFrame,
        take.tempo,
        take.transpose,
        take.octave,
        take.frameCount,
      ]);
    if (!setPlayerTakes(handle, Float64Array.from(pieces))) {
      throw new Error('The takes of the recording do not fit the renderer');
    }
    reservePlayerPages(handle, message.residentPageLimit);
  };

  const release = () => {
    for (const stem of stemTypes) {
      setTrack(stemTracks[stem], emptyLayout);
    }
    setTakes({ takes: [], residentPageLimit: 0 });
  };

  return {
    mount: (layouts, takes) => {
      release();
      for (const stem of stemTypes) {
        setTrack(stemTracks[stem], layouts[stem]);
      }
      setTakes(takes);
    },
    release,
    setTakes,
    put: (page) => {
      const pointer = playerPageInput(
        handle,
        page.track,
        page.index,
        page.samples.length,
      );
      if (pointer !== 0) {
        new Float32Array(
          stretch.memory.buffer,
          pointer,
          page.samples.length,
        ).set(page.samples);
      }
      page.samples.buffer.transfer(0);
    },
    drop: (pages) => {
      for (const page of pages) {
        dropPlayerPage(handle, page.track, page.index);
      }
    },
    setVolumes: (volumes) => {
      setPlayerVolumes(
        handle,
        Float32Array.from(stemTypes, (stem) => volumes[stem] ?? 1),
      );
    },
    setTempoRatio: (tempoRatio) => {
      setPlayerTempo(handle, tempoRatio);
    },
    setTransposeSemitones: (transposeSemitones) => {
      setPlayerTranspose(handle, transposeSemitones);
    },
    setVoice: (voiceOctave, shifted) => {
      setPlayerVoice(handle, voiceOctave, shifted);
    },
    setRecordingVolume: (volume) => {
      setPlayerRecordingVolume(handle, volume);
    },
    setMetronome: (message) => {
      setMetronomeBeats(handle, message.beatsInSamples, message.downbeatMask);
      setMetronome(handle, message.enabled, message.volume);
    },
    refill: () => {
      refillPlayer(handle);
    },
    apply: (at, command) => {
      if (!applyPlayer(handle, at, command)) {
        throw new Error(`The player does not know the command ${command[0]}`);
      }
    },
    input: (input, frameCount) => {
      const channels = Math.min(input?.length ?? 0, inputChannels);
      if (!input || channels === 0) {
        return 0;
      }
      const views = viewInput(frameCount);
      for (let channel = 0; channel < channels; channel += 1) {
        const samples = input[channel];
        if (samples.length !== frameCount) {
          // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, an input of another length stops the player
          throw new Error(
            `The input's channel ${channel} holds ${samples.length} frames, the output ${frameCount}`,
          );
        }
        views[channel].set(samples);
      }
      return channels;
    },
    begin: (at, frameCount, channels) => {
      const rolling = beginPlayerQuantum(handle, at, frameCount, channels);
      if (rolling === undefined) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, an input the player refuses stops it
        throw new Error(
          `The player refused an input of ${channels} channels and ${frameCount} frames`,
        );
      }
      return rolling;
    },
    end: () => {
      if (!endPlayerQuantum(handle)) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, a quantum the player did not begin stops it
        throw new Error('The player ended a quantum it did not begin');
      }
    },
    events: () => {
      const length = takePlayerEvents(handle);
      if (heap.buffer !== stretch.memory.buffer) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows
        heap = new Float64Array(stretch.memory.buffer);
        events.words = heap;
      }
      events.start = playerEvents(handle) / Float64Array.BYTES_PER_ELEMENT;
      events.end = events.start + length;
      return events;
    },
    chunkFrames: playerChunkFrames(),
    play: (outputs, frameCount) => {
      const rendered = viewOutput(frameCount);
      for (let channel = 0; channel < outputs.length; channel += 1) {
        outputs[channel].set(rendered[Math.min(channel, outputChannels - 1)]);
      }
    },
  };
};
