import { type InitOutput, PlayerEventKind } from '@musetric/dsp/stretch';
import { type PortDispatch } from '@musetric/utils/cross/messagePort';
import { type ObserveOutputBreak } from './outputBreak.worklet.js';
import { createPlayerCore } from './playerCore.worklet.js';
import {
  ackWordCount,
  commandWords,
  loopTurnWordCount,
  playheadWordCount,
  readAck,
  readLine,
  readLoop,
  readLoopTurn,
  type TrackVolumes,
  windowWordCount,
} from './playerWords.cross.js';
import {
  type playerChannel,
  type playerDataChannel,
  type PlayerOutboundMethods,
  type PlayerPort,
  playheadChannel,
} from './protocol.cross.js';
import { recordingStreamChannel } from './recordingStream.cross.js';

const dispatchNow: PortDispatch = (handler, payload) => {
  handler(payload);
};

export type CreatePlayerRuntimeOptions = {
  port: ReturnType<typeof playerChannel.inbound<MessagePort>>;
  dataPort: ReturnType<typeof playerDataChannel.inbound<MessagePort>>;
  playheadPorts: PlayerPort[];
  sampleRate: number;
  stretch: InitOutput;
  getCurrentFrame: () => number;
  observeOutputBreak?: ObserveOutputBreak;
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
  const trackVolumes: TrackVolumes = {};
  const takePorts = new Map<number, MessagePort>();
  let lastTake = 0;
  const chunkPool: Float32Array<ArrayBuffer>[] = [];
  let stream: RecordingStream | undefined = undefined;
  let sounding = false;
  let lost = false;
  let outputCheck: number | undefined = undefined;
  let fadingStop: number | undefined = undefined;

  const takeOutput = () => {
    if (lost) {
      lost = false;
      core.takeOutput();
    }
  };

  type ReadEvent = (words: Float64Array, at: number) => number;
  const readers: ReadEvent[] = [];
  readers[PlayerEventKind.Ack] = (words, at) => {
    if (fadingStop !== undefined && words[at + 1] >= fadingStop) {
      fadingStop = undefined;
    }
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- an ack, once per command or change of motion
    port.methods.setPlaying(readAck(words, at));
    return at + ackWordCount;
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
    return at + playheadWordCount;
  };
  readers[PlayerEventKind.RequestWindow] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- a window request, on a jump or after 12000 frames of the song
    dataPort.methods.requestWindow({
      frameIndex: words[at + 1],
      loop: readLoop(words, at + 2),
    });
    return at + windowWordCount;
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
      const offset = words[at + 4];
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take ends
      stream.methods.flush({
        sequence,
        tap: offset >= 0 ? { startFrame: words[at + 3], offset } : undefined,
      });
    }
    stream = undefined;
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a take ends
    port.methods.recordingFlushed({ sequence });
    return at + 5;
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

  readers[PlayerEventKind.LoopTurned] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per turn of a loop
    port.methods.loopTurned(readLoopTurn(words, at));
    return at + loopTurnWordCount;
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
      apply(commandWords.mount(message.frameCount));
    },
    setTakes: core.setTakes,
    putPage: core.put,
    dropPages: (message) => {
      core.drop(message.pages);
    },
    unmount: () => {
      apply(commandWords.unmount());
      takeOutput();
      core.release();
    },
  });

  port.bindHandlers({
    play: (message) => {
      apply(commandWords.play(message));
    },
    stop: (message) => {
      fadingStop = message.command;
      apply(commandWords.stop(message));
    },
    setFrozen: (message) => {
      apply(commandWords.setFrozen(message));
    },
    seek: (message) => {
      apply(commandWords.seek(message));
    },
    setLatency: (message) => {
      apply(commandWords.setLatency(message));
    },
    setOutputClock: (message) => {
      apply(commandWords.setOutputClock(message));
    },
    setTransposeSemitones: (message) => {
      apply(commandWords.setTransposeSemitones(message));
    },
    setVoiceOctave: (message) => {
      apply(commandWords.setVoiceOctave(message));
    },
    setTempoRatio: (message) => {
      apply(commandWords.setTempoRatio(message));
    },
    setTrackVolume: (message) => {
      trackVolumes[message.stemType] = message.volume;
      apply(commandWords.setVolumes(trackVolumes));
    },
    setRecordingVolume: (message) => {
      apply(commandWords.setRecordingVolume(message));
    },
    setLimiter: (message) => {
      apply(commandWords.setLimiter(message));
    },
    setMetronome: (message) => {
      core.setMetronome(message);
    },
    setRange: (message) => {
      apply(commandWords.setRange(message));
    },
    startRecording: (message) => {
      lastTake += 1;
      takePorts.set(lastTake, message.notificationPort);
      apply(commandWords.startRecording(lastTake, message));
    },
    flushRecording: () => {
      apply(commandWords.flushRecording());
    },
    moveRun: (message) => {
      apply(commandWords.moveRun(message));
    },
    unmute: () => {
      takeOutput();
    },
    confirmOutput: (message) => {
      outputCheck = message.sequence;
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
      const stood = options.observeOutputBreak?.(frameCount);
      const endsFade = stood === 'slept' && fadingStop !== undefined && !lost;
      if (endsFade) {
        core.loseOutput();
      } else if (typeof stood === 'number' && sounding) {
        lost = true;
        core.loseOutput();
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the output stood while the song played
        port.methods.outputBroke({ sinceMs: stood });
      }
      const channels = core.input(inputs[0], frameCount);
      const outputFrame = options.getCurrentFrame();
      const rolling = core.begin(outputFrame, frameCount, channels);
      if (endsFade) {
        core.takeOutput();
      }
      post();
      sounding = rolling;
      if (rolling) {
        core.end();
        core.play(outputs, frameCount);
        post();
        if (outputCheck !== undefined && !lost) {
          // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per requested confirmation after an output stand
          port.methods.outputReady({ sequence: outputCheck, outputFrame });
          outputCheck = undefined;
        }
      }
    },
  };
};
