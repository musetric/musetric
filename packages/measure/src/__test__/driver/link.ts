export type LinkEnds = {
  deliver: (text: string) => void;
  fail: (reason: string) => void;
};

export type PageLink = {
  send: (text: string) => Promise<void>;
  sendInput?: (method: string, params: object) => Promise<unknown>;
  close: () => void;
};
