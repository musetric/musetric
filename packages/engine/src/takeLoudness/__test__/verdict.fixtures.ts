const phraseBlocks = 30;
const pauseBlocks = 5;
export const roomDb = -60;

export const singLead = (seconds: number): number[] =>
  Array.from({ length: seconds * 10 }, (_, block) => {
    const at = block % (phraseBlocks + pauseBlocks);
    return at < phraseBlocks ? -20 + 4 * Math.sin(block / 3) : -80;
  });

export const singAlong = (
  lead: readonly number[],
  offsetDb: (block: number) => number,
): number[] =>
  lead.map((level, block) => Math.max(roomDb, level + offsetDb(block)));
