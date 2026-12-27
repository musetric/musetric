const silentDb = -120;
const quietestHeardDb = -70;
const gateDb = 10;

export const powerOf = (db: number) => 10 ** (db / 10);

export const levelOf = (power: number) =>
  power > 0 ? 10 * Math.log10(power) : silentDb;

export const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

export const meanLevel = (values: readonly number[]) =>
  levelOf(mean(values.map(powerOf)));

export const gatedLevel = (levels: readonly number[]): number | undefined => {
  const loud = levels.filter((level) => level > quietestHeardDb);
  if (loud.length === 0) {
    return undefined;
  }
  const gate = meanLevel(loud) - gateDb;
  return meanLevel(loud.filter((level) => level > gate));
};
