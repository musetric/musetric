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

export type PieceModel = {
  getPiece: () => PieceSpan | undefined;
  getView: () => PieceSpan;
  subscribe: (listener: () => void) => () => void;
  moveEdge: (edge: PieceEdge, position: number) => { limited: boolean };
  dropEdge: (edge: PieceEdge) => void;
  growView: (edge: PieceEdge, ratio: number) => void;
};
