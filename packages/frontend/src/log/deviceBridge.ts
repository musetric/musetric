export type DeviceBridge = {
  countFrames: (counting: boolean) => void;
  takeFrameCount: () => number;
  readDevice: () => string;
  readLastEnds: () => string;
};

type DeviceWindow = Window & {
  MusetricLog?: DeviceBridge;
};

export const readDeviceBridge = (): DeviceBridge | undefined => {
  const target: DeviceWindow = window;
  return target.MusetricLog;
};
