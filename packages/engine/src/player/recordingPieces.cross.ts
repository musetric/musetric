export type RecordingPiece = {
  songStartFrame: number;
  tempo: number;
  frameCount: number;
};

export const pieceSongEnd = (piece: RecordingPiece): number =>
  piece.songStartFrame + piece.frameCount * piece.tempo;

export type GainedPiece = { gainDb: number };

export const pieceGain = (piece: GainedPiece): number =>
  10 ** (piece.gainDb / 20);

export type RecordingSegment<Piece extends RecordingPiece> = {
  songStartFrame: number;
  songEndFrame: number;
  piece: Piece;
};

export const toRecordingSegments = <Piece extends RecordingPiece>(
  pieces: readonly Piece[],
): RecordingSegment<Piece>[] => {
  let segments: RecordingSegment<Piece>[] = [];
  for (const piece of pieces) {
    const start = piece.songStartFrame;
    const end = pieceSongEnd(piece);
    if (end <= start) {
      continue;
    }
    const kept: RecordingSegment<Piece>[] = [];
    for (const segment of segments) {
      if (segment.songEndFrame <= start || segment.songStartFrame >= end) {
        kept.push(segment);
        continue;
      }
      if (segment.songStartFrame < start) {
        kept.push({ ...segment, songEndFrame: start });
      }
      if (segment.songEndFrame > end) {
        kept.push({ ...segment, songStartFrame: end });
      }
    }
    kept.push({ songStartFrame: start, songEndFrame: end, piece });
    segments = kept.toSorted(
      (left, right) => left.songStartFrame - right.songStartFrame,
    );
  }
  return segments;
};

export const recordedAt = (
  piece: RecordingPiece,
  songFrame: number,
): number | undefined => {
  const at = Math.round((songFrame - piece.songStartFrame) / piece.tempo);
  return at >= 0 && at < piece.frameCount ? at : undefined;
};

export const crossFrames = 256;

export const fade = (frame: number, reach: number): number => {
  if (frame >= reach) {
    return 0;
  }
  const left = 1 - (frame + 1) / (reach + 1);
  return left * left * (3 - 2 * left);
};

export type CrossedEdges = {
  rose: boolean;
  falls: boolean;
};

export const crossedSpans = (
  frameCount: number,
  edges: CrossedEdges,
): [number, number][] => {
  const reach = Math.min(crossFrames, frameCount);
  const headEnd = edges.rose ? reach : 0;
  const tailStart = Math.max(
    headEnd,
    edges.falls ? frameCount - reach : frameCount,
  );
  return [
    [0, headEnd],
    [tailStart, frameCount],
  ];
};

export const underWeight = (
  frame: number,
  frameCount: number,
  edges: CrossedEdges,
): number => {
  const reach = Math.min(crossFrames, frameCount);
  const rising = edges.rose ? 1 - fade(frame, crossFrames) : 1;
  const falling =
    edges.falls && frame >= frameCount - reach
      ? fade(frame - (frameCount - reach), reach)
      : 1;
  return 1 - rising * falling;
};
