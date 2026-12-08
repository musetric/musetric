import { api } from '@musetric/api';

const reconnectDelayMs = (attempt: number) =>
  Math.min(500 * 2 ** attempt, 2000);

const silenceMs = 4000;

const createWebSocketUrl = (projectId: number) => {
  const url = new URL(
    api.project.realtime.base.endpoint({ projectId }),
    self.location.href,
  );
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
};

export type HostEvent = Exclude<api.project.realtime.Event, { type: 'beat' }>;

type Connection = {
  socket: WebSocket;
  pendingMessages: string[];
  silence?: ReturnType<typeof setTimeout>;
};

export type ProjectRealtimeOptions = {
  projectId: number;
  onOpen: (reopened: boolean) => void;
  onEvent: (event: HostEvent) => void;
  onPacket: (packet: ArrayBuffer) => void;
  onClose: (code: number, droppedAt: number) => void;
};

export type ProjectRealtime = {
  reconnect: () => void;
  drop: () => void;
  close: () => void;
  isOpen: () => boolean;
  sendJson: (message: object) => void;
  sendBinary: (packet: ArrayBuffer) => void;
};

export const createProjectRealtime = (
  options: ProjectRealtimeOptions,
): ProjectRealtime => {
  const { projectId, onOpen, onEvent, onPacket, onClose } = options;
  let connection: Connection | undefined = undefined;
  let closed = false;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | undefined = undefined;
  let heardAt = Date.now();

  const flush = () => {
    if (connection?.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    for (const message of connection.pendingMessages) {
      connection.socket.send(message);
    }
    connection.pendingMessages = [];
  };

  const isOpen = () =>
    !closed && connection?.socket.readyState === WebSocket.OPEN;

  const lose = (socket: WebSocket) => {
    if (connection?.socket !== socket) {
      return false;
    }
    clearTimeout(connection.silence);
    connection = undefined;
    return !closed;
  };

  const connect = () => {
    clearTimeout(retry);
    const socket = new WebSocket(createWebSocketUrl(projectId));
    socket.binaryType = 'arraybuffer';
    const current: Connection = { socket, pendingMessages: [] };
    connection = current;
    const drop = (code: number) => {
      if (!lose(socket)) {
        return;
      }
      retry = setTimeout(connect, reconnectDelayMs(attempt));
      attempt += 1;
      onClose(code, heardAt);
    };
    const watch = () => {
      clearTimeout(current.silence);
      current.silence = setTimeout(() => {
        socket.close();
        drop(1006);
      }, silenceMs);
    };
    watch();
    socket.addEventListener('open', () => {
      if (closed || connection?.socket !== socket) {
        return;
      }
      heardAt = Date.now();
      watch();
      const reopened = attempt > 0;
      attempt = 0;
      onOpen(reopened);
      flush();
    });
    socket.addEventListener(
      'message',
      (event: MessageEvent<string | ArrayBuffer>) => {
        if (connection?.socket !== socket) {
          return;
        }
        heardAt = Date.now();
        watch();
        try {
          if (typeof event.data !== 'string') {
            onPacket(event.data);
            return;
          }
          const parsed: api.project.realtime.Event = JSON.parse(event.data);
          if (parsed.type !== 'beat') {
            onEvent(parsed);
          }
        } catch (error) {
          console.error('Failed to process project realtime event', error);
        }
      },
    );
    socket.addEventListener('close', (event) => {
      drop(event.code);
    });
  };

  connect();

  return {
    reconnect: () => {
      if (!connection) {
        connect();
      }
    },
    drop: () => {
      connection?.socket.close();
    },
    close: () => {
      closed = true;
      clearTimeout(retry);
      clearTimeout(connection?.silence);
      connection?.socket.close();
    },
    isOpen,
    sendJson: (message) => {
      if (!connection || closed) {
        return;
      }
      const json = JSON.stringify(message);
      if (connection.socket.readyState === WebSocket.OPEN) {
        flush();
        connection.socket.send(json);
        return;
      }
      connection.pendingMessages.push(json);
    },
    sendBinary: (packet) => {
      if (!connection || !isOpen()) {
        throw new Error('Project realtime socket is not open');
      }
      flush();
      connection.socket.send(packet);
    },
  };
};
