import { type api } from '@musetric/api';
import { type TakeRefusal } from './protocol.cross.js';
import {
  createProjectRealtime,
  type ProjectRealtime,
} from './realtime.worker.js';
import { isRecordingListEvent } from './recordingList.worker.js';
import {
  askForSong,
  createSongGuard,
  type OpenedSong,
  type SongGuard,
} from './songCheck.worker.js';
import {
  createTakeDelivery,
  type TakeDelivery,
  type TakeStart,
} from './takeDelivery.worker.js';
import { type HeldTake } from './takePages.worker.js';

const missingProjectCloseCode = 1008;

export type ProjectRoom = {
  projectId: number;
  realtime: ProjectRealtime;
  takes: TakeDelivery;
  guard: SongGuard;
  stemBlobIds?: OpenedSong['stemBlobIds'];
};

export type ProjectRoomsOptions = {
  onOpen: (projectId: number, reopened: boolean) => void;
  onEvent: (event: api.project.realtime.Event) => void;
  onPacket: (packet: ArrayBuffer) => void;
  onClose: (droppedAt: number) => void;
  onRestored: (cut: boolean) => void;
  onTakeRefused: (takeId: string, reason: TakeRefusal) => void;
  onTakeMoved: (take: HeldTake) => void;
  onTakeHeld: (message: { held: boolean }) => void;
  onGone: () => void;
};

export type ProjectRooms = {
  shown: () => ProjectRoom | undefined;
  reconnect: () => void;
  saveLeftTakes: () => void;
  delivering: (takeId: string) => ProjectRoom | undefined;
  enter: (projectId: number) => ProjectRoom;
  begin: (
    room: ProjectRoom,
    start: TakeStart,
    onChunk: Parameters<TakeDelivery['begin']>[1],
  ) => void;
  leave: () => void;
  leavePage: () => void;
  lose: () => void;
  holdsSong: (signal: AbortSignal) => Promise<boolean>;
};

export const createProjectRooms = (
  options: ProjectRoomsOptions,
): ProjectRooms => {
  const {
    onOpen,
    onEvent,
    onPacket,
    onClose,
    onRestored,
    onTakeRefused,
    onTakeMoved,
    onTakeHeld,
    onGone,
  } = options;
  const rooms = new Map<number, ProjectRoom>();
  const untold = new Map<number, () => void>();
  let shown: ProjectRoom | undefined = undefined;
  let held = false;

  const tellHeld = () => {
    const holds = [...rooms.values()].some((room) => !room.takes.delivered());
    if (holds !== held) {
      held = holds;
      onTakeHeld({ held });
    }
  };

  const close = (projectId: number) => {
    const room = rooms.get(projectId);
    rooms.delete(projectId);
    room?.guard.drop();
    room?.takes.clear();
    room?.realtime.close();
    tellHeld();
  };

  const lose = (room: ProjectRoom) => {
    room.guard.drop();
    room.realtime.close();
    room.takes.loseAll();
    if (room === shown) {
      onGone();
    }
  };

  const open = (projectId: number): ProjectRoom => {
    const isShown = () => shown?.projectId === projectId;
    const guard = createSongGuard();

    const connect = (reopened: boolean) => {
      if (isShown()) {
        onOpen(projectId, reopened);
      }
      rooms.get(projectId)?.takes.connect();
    };

    const reconnect = async (
      room: ProjectRoom,
      stemBlobIds: OpenedSong['stemBlobIds'],
    ) => {
      const there = await guard.ask({ projectId, stemBlobIds });
      if (there === false) {
        lose(room);
      } else if (there && room.realtime.isOpen()) {
        connect(true);
      }
    };

    const realtime = createProjectRealtime({
      projectId,
      onOpen: (reopened) => {
        const room = rooms.get(projectId);
        if (reopened && room?.stemBlobIds) {
          void reconnect(room, room.stemBlobIds);
        } else {
          connect(reopened);
        }
      },
      onEvent: (event) => {
        if (event.type === 'error') {
          console.error('The host reported an error', projectId, event.error);
        }
        if (isShown()) {
          onEvent(event);
        }
        if (!isRecordingListEvent(event)) {
          rooms.get(projectId)?.takes.apply(event);
        }
      },
      onPacket: (packet) => {
        if (isShown()) {
          onPacket(packet);
        }
      },
      onClose: (code, droppedAt) => {
        console.error('Project realtime socket closed', projectId, code);
        rooms.get(projectId)?.takes.disconnect();
        if (isShown()) {
          onClose(droppedAt);
        } else if (code === missingProjectCloseCode) {
          close(projectId);
        }
      },
    });
    const takes = createTakeDelivery({
      realtime: {
        ...realtime,
        isOpen: () => !guard.isAsking() && realtime.isOpen(),
      },
      onRefused: (takeId, reason) => {
        const tell = () => {
          onTakeRefused(takeId, reason);
        };
        if (isShown()) {
          tell();
        } else {
          untold.set(projectId, tell);
        }
      },
      onDelivered: () => {
        if (isShown()) {
          tellHeld();
        } else {
          close(projectId);
        }
      },
      onRestored: (cut) => {
        if (isShown()) {
          onRestored(cut);
        }
      },
      onMoved: (take) => {
        if (isShown()) {
          onTakeMoved(take);
        }
      },
    });
    const room = { projectId, realtime, takes, guard };
    rooms.set(projectId, room);
    return room;
  };

  return {
    shown: () => shown,
    reconnect: () => {
      shown?.realtime.reconnect();
    },
    saveLeftTakes: () => {
      shown?.realtime.sendJson({ type: 'recording.saveLeft' });
    },
    delivering: (takeId) =>
      [...rooms.values()].find((room) => room.takes.holds(takeId)),
    enter: (projectId) => {
      const left = rooms.get(projectId);
      const room = left ?? open(projectId);
      shown = room;
      if (left?.realtime.isOpen()) {
        onOpen(projectId, false);
      } else if (left) {
        onClose(Date.now());
        left.realtime.reconnect();
      }
      untold.get(projectId)?.();
      untold.delete(projectId);
      return room;
    },
    begin: (room, start, onChunk) => {
      room.takes.begin(start, onChunk);
      tellHeld();
    },
    leave: () => {
      const room = shown;
      shown = undefined;
      if (room?.takes.delivered()) {
        close(room.projectId);
      }
    },
    leavePage: () => {
      for (const { realtime, takes } of rooms.values()) {
        takes.endAll();
        realtime.drop();
      }
    },
    lose: () => {
      if (shown) {
        lose(shown);
      }
    },
    holdsSong: async (signal) => {
      const { projectId, stemBlobIds } = shown ?? {};
      if (projectId === undefined || !stemBlobIds) {
        return false;
      }
      return askForSong({ projectId, stemBlobIds }, signal).catch(() => false);
    },
  };
};
