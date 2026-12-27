import { stemTypes } from '@musetric/audio/es';
import {
  type LiveTakeChunk,
  type playerDataChannel,
  type PlayerStemLayouts,
  type PlayerWindow,
} from '../player/protocol.cross.js';
import {
  type spectrogramDataChannel,
  spectrogramLeadKey,
  type SpectrogramTakes,
} from '../spectrogram/protocol.cross.js';
import { type LivePreview } from './livePreview.worker.js';
import { openStems, type StoredStems } from './openStems.worker.js';
import { type PageReads } from './pageReads.worker.js';
import { createSongReads, type SongReadsOptions } from './songReads.worker.js';
import { readSpectrogramTakePages } from './spectrogramTakeReads.worker.js';
import { listSpectrogramTakes } from './spectrogramTakes.worker.js';
import {
  createStemPageReaders,
  type StemPageReaders,
} from './stemPageReaders.worker.js';
import { type Singer } from './sungPages.worker.js';
import {
  changeTake,
  type TakeChange,
  valuesUnder,
} from './takeChange.cross.js';
import {
  createTakeChanges,
  type LaidTake,
  type StartedTakeChange,
} from './takeChanges.worker.js';
import { hasSameRuns, type HeldTake } from './takePages.worker.js';
import { type TakePiece } from './takePiece.cross.js';
import { readTakePiece } from './takePiece.worker.js';
import {
  finishedSources,
  liveSources,
  loadStored,
  type StoredRecording,
} from './takeSources.worker.js';
import { type TakeSource } from './takeTracks.worker.js';
import { type VoiceWaveReads } from './voiceWave.worker.js';

type PlayerPort = ReturnType<typeof playerDataChannel.outbound<MessagePort>>;

export type CreateProjectAudioOptions = {
  spectrogramPort: ReturnType<
    typeof spectrogramDataChannel.outbound<MessagePort>
  >;
  livePreview: Pick<LivePreview, 'show' | 'place' | 'clear'>;
  voiceWave: Pick<VoiceWaveReads, 'hear' | 'setRecording'>;
  keepAwake: boolean;
  songReads: Pick<SongReadsOptions, 'onFailing' | 'onGone'>;
};

export type ProjectAudio = {
  connectPlayer: (port: PlayerPort) => boolean;
  mount: (
    message: StoredStems,
    signal: AbortSignal,
  ) => Promise<{
    frameCount: number;
  }>;
  setActiveRecording: (recordingId: number | undefined) => void;
  patchLiveTake: (chunk: LiveTakeChunk, take: HeldTake) => void;
  showLiveTake: (take: HeldTake) => void;
  holdTake: (take: HeldTake) => void;
  hideTake: (takeId: string) => void;
  changeTake: (
    takeId: string,
    change: TakeChange,
  ) => (StartedTakeChange & { before: TakeChange }) | undefined;
  layTake: (place: LaidTake | undefined) => void;
  readTakePiece: (takeId: string) => Promise<TakePiece | undefined>;
  getSinger: () => Singer | undefined;
  reconnect: () => void;
  reloadRecording: (finishedTakeId?: string) => void;
  requestTarget: (window: PlayerWindow) => void;
  unmount: () => void;
};

type MountedAudio = StoredStems &
  StoredRecording & {
    frameCount: number;
    layouts: PlayerStemLayouts;
    signal: AbortSignal;
  };

type Reload = {
  finishedTakeId?: string;
  switched?: boolean;
};

export const createProjectAudio = (
  options: CreateProjectAudioOptions,
): ProjectAudio => {
  const { spectrogramPort, livePreview, voiceWave, keepAwake } = options;
  let playerPort: PlayerPort | undefined = undefined;
  let playerOwnsPages = false;
  let readers: StemPageReaders | undefined = undefined;
  let pageReads: PageReads | undefined = undefined;
  let mounted: MountedAudio | undefined = undefined;
  let held: HeldTake | undefined = undefined;
  let live: HeldTake | undefined = undefined;
  let spectrogramSources: TakeSource[] = [];
  let activeRecordingId: number | undefined = undefined;
  let reloading: Promise<void> = Promise.resolve();
  let reloadOnMount: Reload | undefined = undefined;
  const changes = createTakeChanges();

  const sources = (
    audio: MountedAudio,
    changeOf = changes.of,
  ): TakeSource[] => {
    const finished = finishedSources(audio, held, changeOf);
    return [...finished.stored.map(voiceWave.hear), ...finished.held];
  };

  const showVoiceWave = (audio: MountedAudio) => {
    const { stored } = finishedSources(audio, undefined, changes.of);
    voiceWave.setRecording({ ...audio, sources: stored });
  };

  const spectrogramTakes = (audio: MountedAudio): SpectrogramTakes => {
    const liveRuns = live
      ? liveSources(changeTake(live, changes.of(live.takeId)), audio)
      : [];
    const laid = sources(audio);
    spectrogramSources = [...laid, ...liveRuns];
    const listed = listSpectrogramTakes({ laid, live, liveRuns });
    livePreview.show(listed.preview);
    return listed.shown;
  };

  const showSpectrogramTakes = () => {
    if (mounted) {
      spectrogramPort.methods.setTakes(spectrogramTakes(mounted));
    }
  };

  const showLiveTake = (take: HeldTake) => {
    live = take;
    showSpectrogramTakes();
  };

  const showTakes = () => {
    if (mounted) {
      pageReads?.setTakes(sources(mounted));
      showVoiceWave(mounted);
    }
    showSpectrogramTakes();
  };

  const reloadPieces = async (reload: Reload, current: MountedAudio) => {
    const recordingId = activeRecordingId;
    if (reload.switched && current.recordingId === recordingId) {
      return;
    }
    const forgetAccepted = changes.startReading();
    const stored = await loadStored(current, recordingId, current.signal);
    current.signal.throwIfAborted();
    if (activeRecordingId !== recordingId) {
      return;
    }
    forgetAccepted(stored.pieces);
    const switched =
      Boolean(reload.switched) || current.recordingId !== recordingId;
    current.recordingId = stored.recordingId;
    current.pieces = stored.pieces;
    if (switched || (held && held.takeId === reload.finishedTakeId)) {
      held = undefined;
    }
    if (switched || (live && live.takeId === reload.finishedTakeId)) {
      live = undefined;
    }
    showTakes();
  };

  const mountPlayer = (audio: MountedAudio, reads: PageReads) => {
    playerPort?.methods.mount({
      projectId: audio.projectId,
      frameCount: audio.frameCount,
      layouts: audio.layouts,
      ...reads.takes(),
    });
  };

  const queueReload = (reload: Reload) => {
    reloading = reloading.then(async () => {
      const current = mounted;
      if (!current) {
        reloadOnMount = { finishedTakeId: reload.finishedTakeId };
        return;
      }
      try {
        await reloadPieces(reload, current);
      } catch (error) {
        if (!current.signal.aborted) {
          console.error('Failed to reload the recording', error);
        }
      }
    });
  };

  const createReads = (audio: MountedAudio, current: StemPageReaders) =>
    createSongReads({
      song: audio,
      readers: current,
      layouts: audio.layouts,
      takes: sources(audio),
      sampleRate: audio.sampleRate,
      putPage: (page) => {
        playerPort?.methods.putPage(page);
      },
      dropPages: (pages) => {
        playerPort?.methods.dropPages({ pages });
      },
      setTakes: (takes) => {
        playerPort?.methods.setTakes(takes);
      },
      putLeadPage: (page) => {
        spectrogramPort.methods.putPage({ key: spectrogramLeadKey, ...page });
      },
      ...options.songReads,
    });

  spectrogramPort.bindHandlers({
    requestPages: (message) => {
      const { key, indices } = message;
      if (key === spectrogramLeadKey) {
        pageReads?.requestLeadPages(indices);
        return;
      }
      if (!mounted) {
        return;
      }
      const current = mounted;
      readSpectrogramTakePages({
        ...message,
        signal: current.signal,
        isCurrentProject: () => mounted === current,
        findSource: () => spectrogramSources.find((item) => item.key === key),
        put: spectrogramPort.methods.putPage,
        failed: spectrogramPort.methods.pageFailed,
      });
    },
  });

  const getSinger = () =>
    mounted && readers && { lead: readers.lead, layout: mounted.layouts.lead };

  return {
    connectPlayer: (port) => {
      playerPort = port;
      port.bindHandlers({
        requestWindow: (message) => {
          pageReads?.requestWindow(message);
        },
        ownPages: () => {
          playerOwnsPages = true;
          pageReads?.leavePlayer();
        },
      });
      if (!mounted || !pageReads) {
        return false;
      }
      pageReads.forgetPlayer();
      mountPlayer(mounted, pageReads);
      return true;
    },
    mount: async (message, signal) => {
      const recordingId = activeRecordingId;
      readers ??= createStemPageReaders(keepAwake);
      const current = readers;
      pageReads?.close();
      pageReads = undefined;
      const [stems, stored] = await Promise.all([
        openStems(current, message, signal),
        loadStored(message, recordingId, signal),
      ]);
      signal.throwIfAborted();
      const audio: MountedAudio = {
        ...message,
        ...stems,
        ...stored,
        signal,
      };
      held = undefined;
      live = undefined;
      mounted = audio;
      pageReads = createReads(audio, current);
      if (playerOwnsPages) {
        pageReads.leavePlayer();
      }
      livePreview.clear();
      spectrogramPort.methods.mount({
        lead: audio.layouts.lead,
        ...spectrogramTakes(audio),
      });
      mountPlayer(audio, pageReads);
      showVoiceWave(audio);
      const pending = reloadOnMount;
      reloadOnMount = undefined;
      if (pending || activeRecordingId !== recordingId) {
        queueReload(pending ?? {});
      }
      return { frameCount: audio.frameCount };
    },
    setActiveRecording: (recordingId) => {
      if (activeRecordingId === recordingId) {
        return;
      }
      activeRecordingId = recordingId;
      if (!mounted) {
        return;
      }
      queueReload({ switched: true });
    },
    patchLiveTake: (chunk, take) => {
      if (!live || !hasSameRuns(live, take)) {
        showLiveTake(take);
      }
      livePreview.place(chunk.offset, chunk.samples.slice());
    },
    showLiveTake,
    holdTake: (take) => {
      held = take;
      if (live?.takeId === take.takeId) {
        live = undefined;
      }
      showTakes();
    },
    hideTake: (takeId) => {
      if (held?.takeId === takeId) {
        held = undefined;
        showTakes();
      }
      if (live?.takeId === takeId) {
        live = undefined;
        showSpectrogramTakes();
      }
    },
    changeTake: (takeId, change) => {
      const take =
        [held, live].find((item) => item?.takeId === takeId) ??
        mounted?.pieces.find((piece) => piece.takeId === takeId);
      if (!mounted || !take) {
        return undefined;
      }
      const before = valuesUnder({ ...take, ...changes.of(takeId) }, change);
      return { ...changes.start(takeId, change, showTakes), before };
    },
    layTake: (place) => {
      changes.lay(place, showTakes);
    },
    getSinger,
    readTakePiece: async (takeId) => {
      const singer = getSinger();
      if (!mounted || !singer) {
        return undefined;
      }
      const { sampleRate, signal } = mounted;
      const own = sources(mounted, () => ({ movedFrames: 0 })).filter(
        (source) => source.takeId === takeId,
      );
      return readTakePiece({ ...singer, sources: own, sampleRate }, signal);
    },
    reconnect: () => {
      pageReads?.reconnect();
    },
    reloadRecording: (finishedTakeId) => {
      queueReload({ finishedTakeId });
    },
    requestTarget: (window) => {
      pageReads?.requestTarget(window);
    },
    unmount: () => {
      mounted = undefined;
      held = undefined;
      live = undefined;
      spectrogramSources = [];
      voiceWave.setRecording(undefined);
      pageReads?.close();
      pageReads = undefined;
      if (readers) {
        for (const stem of stemTypes) {
          readers[stem].close();
        }
      }
      reloadOnMount = undefined;
      changes.clear();
      activeRecordingId = undefined;
      playerPort?.methods.unmount();
      livePreview.clear();
      spectrogramPort.methods.unmount();
    },
  };
};
