import { type StemType } from '@musetric/audio/es';
import { type InitOutput } from '@musetric/dsp/stretch';
import { type PlayerMotion, type PlayheadValue } from '@musetric/transport';
import { type EngineRange } from '../protocol.cross.js';
import { createPlayerCore } from './playerCore.worklet.js';
import { playheadChannel } from './playhead.cross.js';
import {
  type playerChannel,
  type playerDataChannel,
  type PlayerOutboundMethods,
} from './protocol.cross.js';
import {
  createRecordingRuntime,
  type StartRecordingMessage,
} from './recording.worklet.js';

const play = 1;
const stop = 2;
const setFrozen = 3;
const seek = 4;
const setLatency = 5;
const setOutputOffset = 6;
const setRange = 7;
const startRecording = 8;
const mount = 9;
const unmount = 10;

const ack = 1;
const mounted = 2;
const playhead = 3;
const requestWindow = 4;
const recordingStart = 5;
const recordingSeek = 6;
const recordingInputReset = 7;

const motions: PlayerMotion[] = ['stopped', 'rolling', 'held', 'buffering'];

const readLoop = (words: Float64Array, at: number): EngineRange | undefined =>
  words[at] === 1
    ? { fromFrame: words[at + 1], toFrame: words[at + 2] }
    : undefined;

const recordingViewLength = 8;

type RecordingView = {
  playing: boolean;
  frameIndex: number;
  pendingOutputFrameCount: number;
  tempoRatio: number;
  loop: EngineRange | undefined;
  inputLatencyFrameCount: number;
};

const readRecordingView = (
  view: RecordingView,
  words: Float64Array,
  at: number,
) => {
  view.playing = words[at] === 1;
  view.frameIndex = words[at + 1];
  view.pendingOutputFrameCount = words[at + 2];
  view.tempoRatio = words[at + 3];
  view.loop = readLoop(words, at + 4);
  view.inputLatencyFrameCount = words[at + 7];
};

const readLine = (words: Float64Array, at: number): PlayheadValue => {
  const line = {
    frameIndex: words[at + 1],
    revision: words[at + 2],
    outputFrame: words[at + 3],
    startOutputFrame: words[at + 4],
    rate: words[at + 5],
    endFrame: words[at + 6],
  };
  if (words[at] !== 1) {
    return line;
  }
  return {
    ...line,
    outputOffset: words[at + 7] === 1 ? words[at + 8] : undefined,
    loop: readLoop(words, at + 9),
  };
};

export type CreatePlayerRuntimeOptions = {
  port: ReturnType<typeof playerChannel.inbound<MessagePort>>;
  dataPort: ReturnType<typeof playerDataChannel.inbound<MessagePort>>;
  playheadPorts: MessagePort[];
  sampleRate: number;
  stretch: InitOutput;
  getCurrentFrame: () => number;
  measure?: PlayerOutboundMethods['measure'];
  countTakeFrames?: (frameCount: number) => void;
};

export type PlayerRuntime = {
  port: ReturnType<typeof playerChannel.inbound<MessagePort>>;
  process: (inputs: Float32Array[][], outputs: Float32Array[]) => void;
};

export const createPlayerRuntime = (
  options: CreatePlayerRuntimeOptions,
): PlayerRuntime => {
  const { port, dataPort } = options;
  const playheads = options.playheadPorts.map(playheadChannel.outbound);
  const core = createPlayerCore(options.stretch, options.sampleRate);
  const trackVolumes: Partial<Record<StemType, number>> = {};
  const recordingMessages: StartRecordingMessage[] = [];
  const recording: RecordingView = {
    playing: false,
    frameIndex: 0,
    pendingOutputFrameCount: 0,
    tempoRatio: 1,
    loop: undefined,
    inputLatencyFrameCount: 0,
  };

  const recordingRuntime = createRecordingRuntime({
    port,
    getPlaying: () => recording.playing,
    getFrameIndex: () => recording.frameIndex,
    getInputLatencyFrameCount: () => recording.inputLatencyFrameCount,
    getPendingOutputFrameCount: () => recording.pendingOutputFrameCount,
    getTempoRatio: () => recording.tempoRatio,
    getLoop: () => recording.loop,
    countTakeFrames: options.countTakeFrames,
  });

  const syncRecording = () => {
    core.setRecording(
      recordingRuntime.isActive(),
      recordingRuntime.isDraining(),
    );
  };

  type ReadEvent = (words: Float64Array, at: number) => number;
  const readers: ReadEvent[] = [];
  readers[ack] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- an ack, once per command or change of motion
    port.methods.setPlaying({
      command: words[at + 1],
      playing: words[at + 2] === 1,
      motion: motions[words[at + 3]],
      frameIndex: words[at + 4],
      revision: words[at + 5],
      positionJump: words[at + 6] === 1 ? true : undefined,
      glide: words[at + 7] === 1 ? true : undefined,
    });
    return at + 8;
  };
  readers[mounted] = (_words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a song is mounted
    port.methods.mounted();
    return at + 1;
  };
  readers[playhead] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- the playhead's 15 Hz pulse, or a change of its line
    const line = readLine(words, at + 1);
    for (let index = 0; index < playheads.length; index += 1) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- the playhead's 15 Hz pulse, or a change of its line
      playheads[index].methods.publish(line);
    }
    return at + 13;
  };
  readers[requestWindow] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- a window request, on a jump or after 12000 frames of the song
    dataPort.methods.requestWindow({
      frameIndex: words[at + 1],
      loop: readLoop(words, at + 2),
    });
    return at + 5;
  };
  readers[recordingStart] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take starts
    readRecordingView(recording, words, at + 1);
    const message = recordingMessages.shift();
    if (!message) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, a take the worklet was not sent stops the player
      throw new Error('The player started a take it was not sent');
    }
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take starts
    recordingRuntime.start(message);
    return at + 1 + recordingViewLength;
  };
  readers[recordingSeek] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, at a seek
    readRecordingView(recording, words, at + 2);
    if (recordingRuntime.isActive()) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, at a seek during a take
      recordingRuntime.handleSeek(words[at + 1]);
    }
    return at + 2 + recordingViewLength;
  };
  readers[recordingInputReset] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the song starts or stops
    readRecordingView(recording, words, at + 1);
    recordingRuntime.resetInputOffset();
    return at + 1 + recordingViewLength;
  };

  const post = () => {
    const { words, start, end } = core.events();
    let at = start;
    while (at < end) {
      const read = readers.at(words[at]);
      if (!read) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, an event the shell does not know stops the player
        throw new Error(`The player posted an unknown event ${words[at]}`);
      }
      at = read(words, at);
    }
    syncRecording();
  };

  const apply = (command: number[]) => {
    core.apply(options.getCurrentFrame(), command);
    post();
  };

  dataPort.bindHandlers({
    mount: (message) => {
      core.mount(message.layouts, message);
      apply([mount, message.frameCount]);
    },
    setTakes: core.setTakes,
    putPage: core.put,
    dropPages: (message) => {
      core.drop(message.pages);
    },
    unmount: () => {
      apply([unmount]);
      core.release();
    },
  });

  port.bindHandlers({
    play: (message) => {
      apply([
        play,
        message.command,
        message.revision,
        message.latencyFrameCount,
        message.inputLatencyFrameCount,
      ]);
    },
    stop: (message) => {
      apply([stop, message.command, message.revision, message.frameIndex]);
    },
    setFrozen: (message) => {
      apply([setFrozen, message.command, message.frozen ? 1 : 0]);
    },
    seek: (message) => {
      apply([seek, message.command, message.revision, message.frameIndex]);
    },
    setLatency: (message) => {
      apply([
        setLatency,
        message.latencyFrameCount,
        message.inputLatencyFrameCount,
      ]);
    },
    setOutputClock: (message) => {
      apply([setOutputOffset, message.outputOffset]);
    },
    setTransposeSemitones: (message) => {
      core.setTransposeSemitones(message.transposeSemitones);
    },
    setVoiceOctave: (message) => {
      core.setVoice(message.voiceOctave, message.shifted);
      core.refill();
    },
    setTempoRatio: (message) => {
      core.setTempoRatio(message.tempoRatio);
    },
    setTrackVolume: (message) => {
      trackVolumes[message.stemType] = message.volume;
      core.setVolumes(trackVolumes);
      core.refill();
    },
    setRecordingVolume: (message) => {
      core.setRecordingVolume(message.volume);
    },
    setMetronome: (message) => {
      core.setMetronome(message);
    },
    setRange: (message) => {
      apply([
        setRange,
        message.command,
        message.range ? 1 : 0,
        message.range?.fromFrame ?? 0,
        message.range?.toFrame ?? 0,
        message.repeat === 'once' ? 1 : 0,
        message.stopFrame === undefined ? 0 : 1,
        message.stopFrame ?? 0,
      ]);
    },
    startRecording: (message) => {
      recordingMessages.push(message);
      apply([
        startRecording,
        message.revision,
        message.latencyFrameCount,
        message.inputLatencyFrameCount,
      ]);
    },
    flushRecording: () => {
      recording.inputLatencyFrameCount = core.inputLatency();
      recordingRuntime.drain();
      syncRecording();
    },
    measure: (message) => {
      options.measure?.(message);
    },
  });

  return {
    port,
    process: (inputs, outputs) => {
      for (let channel = 0; channel < outputs.length; channel += 1) {
        outputs[channel].fill(0);
      }
      const frameCount = outputs[0].length;
      const rolling = core.begin(options.getCurrentFrame(), frameCount);
      post();
      if (rolling) {
        recording.playing = true;
        recordingRuntime.processInput(inputs);
      } else {
        recordingRuntime.processDrain(inputs);
      }
      syncRecording();
      if (core.end()) {
        core.play(outputs, frameCount);
      }
      post();
    },
  };
};
