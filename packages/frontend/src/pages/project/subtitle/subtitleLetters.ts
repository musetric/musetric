const separateLetters =
  /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}]+$/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const readLefts = (text: Text): number[] => {
  const range = document.createRange();
  return Array.from(segmenter.segment(text.data), (letter) => {
    range.setStart(text, letter.index);
    range.setEnd(text, letter.index + letter.segment.length);
    return range.getBoundingClientRect().left;
  });
};

const isOneRow = (word: HTMLElement): boolean =>
  word.offsetHeight < 2 * parseFloat(getComputedStyle(word).fontSize);

export const joinLetters = (word: HTMLElement): void => {
  if (word.childElementCount === 0) {
    return;
  }
  word.replaceChildren(word.textContent);
  word.style.width = '';
  word.style.whiteSpace = '';
};

export const splitLetters = (word: HTMLElement): HTMLElement[] => {
  joinLetters(word);
  const text = word.firstChild;
  if (
    !(text instanceof Text) ||
    !separateLetters.test(text.data) ||
    !isOneRow(word)
  ) {
    return [word];
  }
  const lefts = readLefts(text);
  const { width } = word.getBoundingClientRect();
  const letters = Array.from(segmenter.segment(text.data), (letter) => {
    const element = document.createElement('span');
    element.textContent = letter.segment;
    element.style.display = 'inline-block';
    element.style.position = 'relative';
    return element;
  });
  word.style.width = `${width}px`;
  word.style.whiteSpace = 'nowrap';
  word.replaceChildren(...letters);
  const shifts = letters.map(
    (letter, index) => lefts[index] - letter.getBoundingClientRect().left,
  );
  letters.forEach((letter, index) => {
    letter.style.left = `${shifts[index]}px`;
  });
  return letters;
};
