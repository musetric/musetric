import { type StemType, stemTypes } from '@musetric/audio/es';
import {
  type InitOutput,
  PlayerCommandKind,
  PlayerEventKind,
  PlayerMotionKind,
} from '@musetric/dsp/stretch';
import { type PortDispatch } from '@musetric/utils/cross/messagePort';
import {
  type EngineEventMethods,
  type EnginePlayheadMethods,
  type EngineRange,
} from '../protocol.cross.js';
import { createPlayerCore } from './playerCore.worklet.js';
import {
  type playerChannel,
  type playerDataChannel,
  type PlayerOutboundMethods,
  playheadChannel,
} from './protocol.cross.js';
import { recordingStreamChannel } from './recordingStream.cross.js';

const dispatchNow: PortDispatch = (handler, payload) => {
  handler(payload);
};

type PlayerMotion = Parameters<EngineEventMethods['setPlaying']>[0]['motion'];

const motions: PlayerMotion[] = [];
motions[PlayerMotionKind.Stopped] = 'stopped';
motions[PlayerMotionKind.Rolling] = 'rolling';
motions[PlayerMotionKind.Held] = 'held';
motions[PlayerMotionKind.Buffering] = 'buffering';

const readLoop = (words: Float64Array, at: number): EngineRange | undefined =>
  words[at] === 1
    ? { fromFrame: words[at + 1], toFrame: words[at + 2] }
    : undefined;

type PlayheadValue = Parameters<EnginePlayheadMethods['publish']>[0];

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

type RecordingStream = ReturnType<
  typeof recordingStreamChannel.inboundSync<MessagePort>
>;

export const createPlayerRuntime = (
  options: CreatePlayerRuntimeOptions,
): PlayerRuntime => {
  const { port, dataPort } = options;
  const playheads = options.playheadPorts.map(playheadChannel.outbound);
  const core = createPlayerCore(options.stretch, options.sampleRate);
  const trackVolumes: Partial<Record<StemType, number>> = {};
  const takePorts = new Map<number, MessagePort>();
  let lastTake = 0;
  const chunkPool: Float32Array<ArrayBuffer>[] = [];
  let stream: RecordingStream | undefined = undefined;

  type ReadEvent = (words: Float64Array, at: number) => number;
  const readers: ReadEvent[] = [];
  readers[PlayerEventKind.Ack] = (words, at) => {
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
  readers[PlayerEventKind.Mounted] = (_words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a song is mounted
    port.methods.mounted();
    return at + 1;
  };
  readers[PlayerEventKind.Playhead] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- the playhead's 15 Hz pulse, or a change of its line
    const line = readLine(words, at + 1);
    for (let index = 0; index < playheads.length; index += 1) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- the playhead's 15 Hz pulse, or a change of its line
      playheads[index].methods.publish(line);
    }
    return at + 13;
  };
  readers[PlayerEventKind.RequestWindow] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- a window request, on a jump or after 12000 frames of the song
    dataPort.methods.requestWindow({
      frameIndex: words[at + 1],
      loop: readLoop(words, at + 2),
    });
    return at + 5;
  };
  readers[PlayerEventKind.RecordingStarted] = (words, at) => {
    const take = words[at + 1];
    const notificationPort = takePorts.get(take);
    if (!notificationPort) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, a take the worklet was not sent stops the player
      throw new Error(`The player started the take ${take} it was not sent`);
    }
    takePorts.delete(take);
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take starts
    stream = recordingStreamChannel.inboundSync(notificationPort, dispatchNow);
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take starts
    stream.bindHandlers({
      returnChunk: (returned) => {
        chunkPool.push(returned.samples);
      },
    });
    return at + 2;
  };
  readers[PlayerEventKind.RecordingChunk] = (words, at) => {
    const length = words[at + 4];
    if (!stream) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, a chunk without its take stops the player
      throw new Error('The player wrote a chunk of no take');
    }
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the pool the worker gives back is empty
    const samples = chunkPool.pop() ?? new Float32Array(core.chunkFrames);
    for (let index = 0; index < length; index += 1) {
      samples[index] = words[at + 5 + index];
    }
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- a capture chunk every 256 frames, in a buffer of the pool the worker gives back
    stream.methods.chunk({
      sequence: words[at + 1],
      startFrame: words[at + 2],
      offset: words[at + 3],
      samples:
        length === core.chunkFrames ? samples : samples.subarray(0, length),
    });
    options.countTakeFrames?.(length);
    return at + 5 + length;
  };
  readers[PlayerEventKind.RecordingFlushed] = (words, at) => {
    const sequence = words[at + 1];
    if (words[at + 2] === 1) {
      if (!stream) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, a flush without its take stops the player
        throw new Error('The player flushed no take');
      }
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take ends
      stream.methods.flush({ sequence });
    }
    stream = undefined;
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take ends
    port.methods.recordingFlushed({ sequence });
    return at + 3;
  };
  readers[PlayerEventKind.RecordingPassStarted] = (_words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a pass starts
    port.methods.recordingPassStarted();
    return at + 1;
  };
  readers[PlayerEventKind.RecordingPassEnded] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a pass ends
    port.methods.recordingPassEnded({ complete: words[at + 1] === 1 });
    return at + 2;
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
  };

  const apply = (command: number[]) => {
    core.apply(options.getCurrentFrame(), command);
    post();
  };

  dataPort.bindHandlers({
    mount: (message) => {
      core.mount(message.layouts, message);
      apply([PlayerCommandKind.Mount, message.frameCount]);
    },
    setTakes: core.setTakes,
    putPage: core.put,
    dropPages: (message) => {
      core.drop(message.pages);
    },
    unmount: () => {
      apply([PlayerCommandKind.Unmount]);
      core.release();
    },
  });

  port.bindHandlers({
    play: (message) => {
      apply([
        PlayerCommandKind.Play,
        message.command,
        message.revision,
        message.latencyFrameCount,
        message.inputLatencyFrameCount,
      ]);
    },
    stop: (message) => {
      apply([
        PlayerCommandKind.Stop,
        message.command,
        message.revision,
        message.frameIndex,
      ]);
    },
    setFrozen: (message) => {
      apply([
        PlayerCommandKind.SetFrozen,
        message.command,
        message.frozen ? 1 : 0,
      ]);
    },
    seek: (message) => {
      apply([
        PlayerCommandKind.Seek,
        message.command,
        message.revision,
        message.frameIndex,
      ]);
    },
    setLatency: (message) => {
      apply([
        PlayerCommandKind.SetLatency,
        message.latencyFrameCount,
        message.inputLatencyFrameCount,
      ]);
    },
    setOutputClock: (message) => {
      apply([PlayerCommandKind.SetOutputOffset, message.outputOffset]);
    },
    setTransposeSemitones: (message) => {
      apply([PlayerCommandKind.SetTranspose, message.transposeSemitones]);
    },
    setVoiceOctave: (message) => {
      apply([
        PlayerCommandKind.SetVoice,
        message.voiceOctave,
        message.shifted ? 1 : 0,
      ]);
    },
    setTempoRatio: (message) => {
      apply([PlayerCommandKind.SetTempo, message.tempoRatio]);
    },
    setTrackVolume: (message) => {
      trackVolumes[message.stemType] = message.volume;
      apply([
        PlayerCommandKind.SetVolumes,
        ...stemTypes.map((stem) => trackVolumes[stem] ?? 1),
      ]);
    },
    setRecordingVolume: (message) => {
      apply([PlayerCommandKind.SetRecordingVolume, message.volume]);
    },
    setMetronome: (message) => {
      core.setMetronome(message);
    },
    setRange: (message) => {
      apply([
        PlayerCommandKind.SetRange,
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
      lastTake += 1;
      takePorts.set(lastTake, message.notificationPort);
      apply([
        PlayerCommandKind.StartRecording,
        lastTake,
        message.revision,
        message.latencyFrameCount,
        message.inputLatencyFrameCount,
        message.frameIndex,
        message.pass === true ? 1 : 0,
      ]);
    },
    flushRecording: () => {
      apply([PlayerCommandKind.FlushRecording]);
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
      const channels = core.input(inputs[0], frameCount);
      const rolling = core.begin(
        options.getCurrentFrame(),
        frameCount,
        channels,
      );
      post();
      if (rolling) {
        core.end();
        core.play(outputs, frameCount);
        post();
      }
    },
  };
};
