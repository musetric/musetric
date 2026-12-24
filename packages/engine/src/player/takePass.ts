export type TakePass = {
  fromFrame: number;
  singFrame: number;
  sungFrame: number;
};

type PassingTake = {
  pass?: TakePass;
  passKept: boolean;
};

export const getCountedPass = (
  take: PassingTake,
  frameIndex: number,
): TakePass | undefined => {
  const { pass, passKept } = take;
  return pass && !passKept && frameIndex < pass.singFrame ? pass : undefined;
};
