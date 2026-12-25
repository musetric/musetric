import en from '../translations/en.json' with { type: 'json' };

const placeholder = /\{\{\w+\}\}/;
const leastLetters = 3;

const toPattern = (text: string) => {
  const parts = text.split(placeholder);
  return { text, parts, letters: parts.join('').length };
};

const patterns = Object.values(en)
  .map(toPattern)
  .filter((pattern) => pattern.letters >= leastLetters)
  .sort((a, b) => b.letters - a.letters);

const fits = (shown: string, parts: string[]): boolean => {
  const [first] = parts;
  if (parts.length === 1) {
    return shown === first || shown.startsWith(`${first}. `);
  }
  let from = 0;
  for (const part of parts) {
    const at = shown.indexOf(part, from);
    if (at < from) {
      return false;
    }
    from = at + part.length;
  }
  return shown.startsWith(first) && shown.endsWith(parts[parts.length - 1]);
};

export const toKnownText = (shown: string): string | undefined => {
  const text = shown.trim();
  return patterns.find((pattern) => fits(text, pattern.parts))?.text;
};
