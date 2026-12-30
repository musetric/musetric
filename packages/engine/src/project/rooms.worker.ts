import { type api } from '@musetric/api';
import { type TakeRefusal } from './protocol.cross.js';
import {
  createProjectRealtime,
  type ProjectRealtime,
} from './realtime.worker.js';
import { isRecordingListEvent } from './recordingList.worker.js';
import {
  askForSong,
  isSameSong,
  type StemBlobIds,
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
  stemBlobIds?: StemBlobIds;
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
    room?.takes.clear();
    room?.realtime.close();
    tellHeld();
  };

  const lose = (room: ProjectRoom) => {
    room.realtime.close();
    room.takes.loseAll();
    if (room === shown) {
      onGone();
    }
  };

  const open = (projectId: number): ProjectRoom => {
    const isShown = () => shown?.projectId === projectId;
    let awaitsSong = false;

    const connect = (reopened: boolean) => {
      if (isShown()) {
        onOpen(projectId, reopened);
      }
      rooms.get(projectId)?.takes.connect();
    };

    const hearSong = (told: Partial<StemBlobIds>) => {
      const room = rooms.get(projectId);
      if (!awaitsSong || !room?.stemBlobIds) {
        return;
      }
      awaitsSong = false;
      if (isSameSong(told, room.stemBlobIds)) {
        connect(true);
      } else {
        lose(room);
      }
    };

    const realtime = createProjectRealtime({
      projectId,
      onOpen: (reopened) => {
        const opened = rooms.get(projectId)?.stemBlobIds;
        awaitsSong = reopened && opened !== undefined;
        if (!awaitsSong) {
          connect(reopened);
        }
      },
      onEvent: (event) => {
        if (event.type === 'project.opened') {
          hearSong(event.stemBlobIds);
          return;
        }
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
        const room = rooms.get(projectId);
        const gone = code === missingProjectCloseCode;
        room?.takes.disconnect();
        if (!isShown()) {
          if (gone) {
            close(projectId);
          }
        } else if (gone && room?.stemBlobIds) {
          lose(room);
        } else {
          onClose(droppedAt);
        }
      },
    });
    const takes = createTakeDelivery({
      realtime: {
        ...realtime,
        isOpen: () => !awaitsSong && realtime.isOpen(),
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
    const room = { projectId, realtime, takes };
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
