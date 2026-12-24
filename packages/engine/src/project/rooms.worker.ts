import { type api } from '@musetric/api';
import { type TakeRefusal } from './protocol.cross.js';
import {
  createProjectRealtime,
  type ProjectRealtime,
} from './realtime.worker.js';
import { isRecordingListEvent } from './recordingList.worker.js';
import {
  createTakeDelivery,
  type TakeDelivery,
} from './takeDelivery.worker.js';
import { type HeldTake } from './takePages.worker.js';

const missingProjectCloseCode = 1008;

export type ProjectRoom = {
  projectId: number;
  realtime: ProjectRealtime;
  takes: TakeDelivery;
};

export type ProjectRoomsOptions = {
  onOpen: (projectId: number, reopened: boolean) => void;
  onEvent: (event: api.project.realtime.Event) => void;
  onPacket: (packet: ArrayBuffer) => void;
  onClose: (droppedAt: number) => void;
  onRestored: (cut: boolean) => void;
  onTakeRefused: (takeId: string, reason: TakeRefusal) => void;
  onTakeMoved: (take: HeldTake) => void;
};

export type ProjectRooms = {
  shown: () => ProjectRoom | undefined;
  delivering: (takeId: string) => ProjectRoom | undefined;
  enter: (projectId: number) => ProjectRoom;
  leave: () => void;
  leavePage: () => void;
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
  } = options;
  const rooms = new Map<number, ProjectRoom>();
  const untold = new Map<number, () => void>();
  let shown: ProjectRoom | undefined = undefined;

  const close = (projectId: number) => {
    const room = rooms.get(projectId);
    rooms.delete(projectId);
    room?.takes.clear();
    room?.realtime.close();
  };

  const open = (projectId: number): ProjectRoom => {
    const isShown = () => shown?.projectId === projectId;
    const realtime = createProjectRealtime({
      projectId,
      onOpen: (reopened) => {
        if (isShown()) {
          onOpen(projectId, reopened);
        }
        rooms.get(projectId)?.takes.connect();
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
      realtime,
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
        if (!isShown()) {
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
  };
};
