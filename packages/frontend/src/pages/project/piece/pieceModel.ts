export type PieceSpan = {
  from: number;
  to: number;
};

export type PieceEdge = keyof PieceSpan;

export type PieceSize = 'full' | 'lane';

export type PieceStep = {
  label: string;
  onStep?: () => void;
};

export type PieceMoved = {
  position: number;
  limited: boolean;
};

export type PieceModel = {
  getPiece: () => PieceSpan | undefined;
  getView: () => PieceSpan;
  subscribe: (listener: () => void) => () => void;
  holdEdge: () => void;
  moveEdge: (edge: PieceEdge, position: number) => PieceMoved;
  pushView: (edge: PieceEdge, share: number, strength: number) => void;
  dropEdge: (edge: PieceEdge) => void;
  leaveEdge: () => void;
};
