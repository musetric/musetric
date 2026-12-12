type WebKitWindow = Window & {
  GestureEvent?: unknown;
};

export const isWebKit = (): boolean => {
  const target: WebKitWindow = window;
  return target.GestureEvent !== undefined;
};
