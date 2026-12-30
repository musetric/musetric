import CloseIcon from '@mui/icons-material/Close';
import { describe, expect, it } from 'vitest';
import { type Notice } from '../notice.js';
import { emptyBook, followNotices } from '../noticeBook.js';

const trouble: Notice = {
  id: 'trouble',
  kind: 'trouble',
  Icon: CloseIcon,
  title: 'It stopped',
};

const isOpenThrough = (notice: Notice, busy: boolean[]) => {
  let book = emptyBook;
  return busy.map((now) => {
    book = followNotices(book, [notice], now);
    return book.pages[notice.id]?.open;
  });
};

describe('the book of the notices', () => {
  it('opens a trouble at rest, and one of a busy time once it is over', () => {
    expect(isOpenThrough(trouble, [false])).toEqual([true]);
    expect(isOpenThrough(trouble, [true, false])).toEqual([false, true]);
  });

  it('never opens a folded notice by itself', () => {
    const folded = { ...trouble, folded: true };
    expect(isOpenThrough(folded, [false, true, false])).toEqual([
      false,
      false,
      false,
    ]);
    expect(isOpenThrough(folded, [true, false])).toEqual([false, false]);
  });
});
