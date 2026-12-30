import { type Notice, type NoticeKind } from './notice.js';

type Page = {
  open: boolean;
  closed: boolean;
  unread: boolean;
};

export type NoticeBook = {
  busy: boolean;
  all: boolean;
  pages: Readonly<Partial<Record<string, Page>>>;
};

export const emptyBook: NoticeBook = { busy: false, all: false, pages: {} };

const comesOpen = (notice: Notice) =>
  !notice.folded && (notice.kind === 'trouble' || notice.kind === 'tip');

const openPage = (notice: Notice, busy: boolean): Page => ({
  open: !busy && comesOpen(notice),
  closed: false,
  unread: busy && notice.kind === 'trouble' && !notice.folded,
});

const turnPage = (page: Page, busy: boolean): Page => {
  if (busy) {
    return page.open ? { ...page, open: false } : page;
  }
  return page.unread ? { ...page, open: true, unread: false } : page;
};

export const followNotices = (
  book: NoticeBook,
  notices: readonly Notice[],
  busy: boolean,
): NoticeBook => {
  const turned = busy !== book.busy;
  const pages: Partial<Record<string, Page>> = {};
  let changed = turned || Object.keys(book.pages).length !== notices.length;
  for (const notice of notices) {
    const before = book.pages[notice.id];
    const kept = before && turned ? turnPage(before, busy) : before;
    const page = kept ?? openPage(notice, busy);
    changed ||= page !== before;
    pages[notice.id] = page;
  }
  return changed ? { busy, all: book.all && !turned, pages } : book;
};

export const changePage = (
  book: NoticeBook,
  id: string,
  change: Partial<Page>,
): NoticeBook => {
  const page = book.pages[id];
  return page
    ? {
        ...book,
        pages: { ...book.pages, [id]: { ...page, unread: false, ...change } },
      }
    : book;
};

const rank: Record<NoticeKind, number> = {
  trouble: 0,
  now: 1,
  advice: 2,
  done: 3,
  tip: 4,
};

const placeOf = (notice: Notice, book: NoticeBook) => {
  if (book.pages[notice.id]?.open) {
    return 0;
  }
  return notice.kind === 'done' ? 1 : 2;
};

export const readNotices = (
  book: NoticeBook,
  notices: readonly Notice[],
): Notice[] =>
  notices
    .filter((notice) => !book.pages[notice.id]?.closed)
    .sort(
      (one, other) =>
        placeOf(one, book) - placeOf(other, book) ||
        rank[one.kind] - rank[other.kind],
    );
