import { PlayerEventKind } from '@musetric/dsp/stretch';
import {
  ackWordCount,
  commandWords,
  loopTurnWordCount,
  playheadWordCount,
  readAck,
  readLine,
  readLoopTurn,
  type TrackVolumes,
  windowWordCount,
} from '../player/playerWords.cross.js';
import {
  playerChannel,
  playerDataChannel,
  type PlayerPort,
  type PlayerTakes,
  playheadChannel,
} from '../player/protocol.cross.js';
import { readTakeKey } from '../player/takeKey.cross.js';
import {
  type NativeBridge,
  type NativeClock,
  type NativeOpened,
  type NativeTake,
  type NativeTakeSound,
} from './bridge.js';

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const toNativeSound = (key: string): NativeTakeSound => {
  const read = readTakeKey(key);
  if ('blobId' in read) {
    return { blob: read.blobId };
  }
  if (read.run !== 0) {
    throw new Error(`A try of a loop is one run, and not ${key}`);
  }
  return { loopTry: read.takeId };
};

const toNativeTakes = (takes: PlayerTakes): NativeTake[] =>
  takes.takes.map((take) => ({ ...take, sound: toNativeSound(take.key) }));

const eventLengths: number[] = [];
eventLengths[PlayerEventKind.Ack] = ackWordCount;
eventLengths[PlayerEventKind.Mounted] = 1;
eventLengths[PlayerEventKind.Playhead] = playheadWordCount;
eventLengths[PlayerEventKind.RequestWindow] = windowWordCount;
eventLengths[PlayerEventKind.RecordingFlushed] = 5;
eventLengths[PlayerEventKind.RecordingPassStarted] = 1;
eventLengths[PlayerEventKind.RecordingPassEnded] = 2;
eventLengths[PlayerEventKind.LoopTurned] = loopTurnWordCount;

export type NativeRuntimeOptions = {
  bridge: NativeBridge;
  port: PlayerPort;
  onOpened: (opened: NativeOpened) => void;
  onClock: (clock: NativeClock) => void;
  onReopened: () => void;
};

export const createNativeRuntime = (options: NativeRuntimeOptions) => {
  const { bridge } = options;
  const port = playerChannel.inbound(options.port);
  const measure = import.meta.env.frontendMeasure === 'true';
  const trackVolumes: TrackVolumes = {};
  let playheads: ReturnType<typeof playheadChannel.outbound<PlayerPort>>[] = [];
  let failed = false;

  const fail = (reason: string) => {
    if (!failed) {
      failed = true;
      port.methods.failed({ reason });
    }
  };

  const failWithCounts = async (reason: string) => {
    try {
      port.methods.measured(await bridge.measure(undefined, false));
    } catch (error) {
      console.error('The native engine told no counts at its failure:', error);
    }
    fail(reason);
  };

  const send = (words: number[]) => {
    bridge.command(words).catch((error: unknown) => {
      fail(describe(error));
    });
  };

  const relay = (promise: Promise<void>) => {
    promise.catch((error: unknown) => {
      fail(describe(error));
    });
  };

  const readEvents = (words: Float64Array) => {
    let at = 0;
    while (at < words.length) {
      const kind = words[at];
      const length = eventLengths.at(kind);
      if (length === undefined) {
        fail(`The native engine posted an event it may not post: ${kind}`);
        return;
      }
      if (kind === PlayerEventKind.Ack) {
        port.methods.setPlaying(readAck(words, at));
      } else if (kind === PlayerEventKind.Mounted) {
        port.methods.mounted();
      } else if (kind === PlayerEventKind.Playhead) {
        const line = readLine(words, at + 1);
        for (const playhead of playheads) {
          playhead.methods.publish(line);
        }
      } else if (kind === PlayerEventKind.RecordingFlushed) {
        port.methods.recordingFlushed({ sequence: words[at + 1] });
      } else if (kind === PlayerEventKind.RecordingPassStarted) {
        port.methods.recordingPassStarted();
      } else if (kind === PlayerEventKind.RecordingPassEnded) {
        port.methods.recordingPassEnded({ complete: words[at + 1] === 1 });
      } else if (kind === PlayerEventKind.LoopTurned) {
        port.methods.loopTurned(readLoopTurn(words, at));
      }
      at += length;
    }
  };

  const unlisten = bridge.listen((event) => {
    if (event.type === 'events') {
      readEvents(Float64Array.from(event.words));
    } else if (event.type === 'clock') {
      options.onClock(event);
    } else if (event.type === 'reopened') {
      console.info('The native engine opened its output again:', event.report);
      options.onReopened();
    } else if (event.type === 'closed') {
      console.info('The native engine found no output:', event.reason);
      port.methods.outputClosed();
    } else if (event.type === 'failed' && measure) {
      void failWithCounts(event.reason);
    } else if (event.type === 'failed') {
      fail(event.reason);
    }
  });

  const bindData = (dataPort: MessagePort) => {
    const data = playerDataChannel.inbound(dataPort);
    data.bindHandlers({
      mount: (mount) => {
        relay(
          bridge.mount({
            projectId: mount.projectId,
            frameCount: mount.frameCount,
            stems: [
              mount.layouts.lead,
              mount.layouts.backing,
              mount.layouts.instrumental,
            ],
            takes: toNativeTakes(mount),
            residentPageLimit: mount.residentPageLimit,
          }),
        );
      },
      setTakes: (takes) => {
        relay(bridge.setTakes(toNativeTakes(takes), takes.residentPageLimit));
      },
      putPage: () => {
        fail('The native engine reads its own pages');
      },
      dropPages: () => {
        fail('The native engine reads its own pages');
      },
      unmount: () => {
        relay(bridge.unmount());
      },
    });
    data.methods.ownPages();
  };

  const bindCommands = () => {
    port.bindHandlers({
      play: (message) => {
        send(commandWords.play(message));
      },
      stop: (message) => {
        send(commandWords.stop(message));
      },
      setFrozen: (message) => {
        send(commandWords.setFrozen(message));
      },
      seek: (message) => {
        send(commandWords.seek(message));
      },
      setLatency: (message) => {
        send(commandWords.setLatency(message));
      },
      setOutputClock: (message) => {
        send(commandWords.setOutputClock(message));
      },
      setTransposeSemitones: (message) => {
        send(commandWords.setTransposeSemitones(message));
      },
      setVoiceOctave: (message) => {
        send(commandWords.setVoiceOctave(message));
      },
      setTempoRatio: (message) => {
        send(commandWords.setTempoRatio(message));
      },
      setTrackVolume: (message) => {
        trackVolumes[message.stemType] = message.volume;
        send(commandWords.setVolumes(trackVolumes));
      },
      setRecordingVolume: (message) => {
        send(commandWords.setRecordingVolume(message));
      },
      setLimiter: (message) => {
        send(commandWords.setLimiter(message));
      },
      setMetronome: (message) => {
        relay(
          bridge.metronome({
            beats: Array.from(message.beatsInSamples),
            downbeats: Array.from(message.downbeatMask),
            enabled: message.enabled,
            volume: message.volume,
          }),
        );
      },
      setRange: (message) => {
        send(commandWords.setRange(message));
      },
      startRecording: () => {
        fail('The native engine starts a take through its input');
      },
      flushRecording: () => {
        send(commandWords.flushRecording());
      },
      moveRun: (message) => {
        send(commandWords.moveRun(message));
      },
      unmute: () => {
        fail('The native engine mutes nothing at a break of its output');
      },
      confirmOutput: () => {
        fail(
          'The native engine reports its output without a browser confirmation',
        );
      },
      measure: (message) => {
        bridge
          .measure(undefined, message.fault !== undefined)
          .then((measured) => {
            port.methods.measured(measured);
          })
          .catch((error: unknown) => {
            fail(describe(error));
          });
      },
    });
  };

  port.bindBoot((message) => {
    playheads = message.playheadPorts.map(playheadChannel.outbound);
    bridge
      .open()
      .then((opened) => {
        console.info('The native engine plays through', opened.output);
        options.onOpened(opened);
        bindData(message.dataPort);
        bindCommands();
        port.methods.booted();
      })
      .catch((error: unknown) => {
        fail(describe(error));
      });
  });

  return {
    close: () => {
      unlisten();
      relay(bridge.close());
    },
  };
};
