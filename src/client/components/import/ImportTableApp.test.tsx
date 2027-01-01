import { expect, test } from "bun:test";
import { renderToString } from "hono/jsx/dom/server";
import {
  FailedRow,
  alreadySaved,
  ImportOutcome,
  importAction,
  matchInstructions,
  rankMatches,
  readQueue,
  MatchingProgress,
  ProgressCard,
  progressAfterImportError,
  settleRowEdit,
  type ProgressState,
} from "./ImportTableApp";

const miss = { success: false, title: "Emma", author: "Jane Austen", reason: "no_match" } as const;
const conflict = {
  ...miss,
  reason: "edition_conflict",
  hiveId: "bk_existing",
  review: "My review",
};

test("suggest only a single title and author match, never a guide or an arbitrary edition", () => {
  const guide = { id: "guide", title: "Emma by Jane Austen", authors: "Study Guides" };
  const other = { id: "other", title: "Emma", authors: "Another Author" };
  const book = { id: "book", title: " EMMA ", authors: "Jane Austen\tEditor" };
  expect(rankMatches(miss, [guide, other]).exactCount).toBe(0);
  expect(rankMatches(miss, [guide, other, book])).toEqual({
    books: [book, guide, other],
    exactCount: 1,
  });
  expect(rankMatches(miss, [guide, book, { ...book, id: "another" }]).exactCount).toBe(2);
});

test("matching distinguishes keeping a copy from adding the available details", () => {
  const saved = { id: "saved", title: "Emma", authors: "Jane Austen", inLibrary: true };
  const other = { ...saved, id: "other", inLibrary: false };
  const prompt = matchInstructions(
    { ...miss, stars: 8, finishedAt: "2011-12-28", review: "Good" },
    [saved, other],
    false,
  );
  expect(prompt).toContain("Keep my copy");
  expect(prompt).toContain("finish date, rating, and review");
  expect(matchInstructions(miss, [saved], false)).not.toContain("Choose");
  expect(matchInstructions(miss, [other], true)).not.toContain("finish date");
});

test("Tribe of Mentors already on Want to Read resolves without choosing a summary", () => {
  const row = {
    ...miss,
    title: "Tribe Of Mentors: Short Life Advice from the Best in the World",
    author: "Timothy Ferriss",
    status: "buzz.bookhive.defs#wantToRead",
  };
  const book = {
    id: "bk_tribe",
    title: row.title.replace(" Of ", " of "),
    authors: row.author,
    inLibrary: true,
  };
  const guide = { id: "guide", title: `Summary of ${row.title}`, authors: "Paul Adams" };
  const ranked = rankMatches(row, [guide, book]);
  const saved = {
    book,
    userBookUri: "at://did:plc:reader/buzz.bookhive.book/1",
    status: row.status,
    stars: 7,
  };
  const viewer = "did:plc:reader";
  expect(alreadySaved(row, ranked, viewer, saved)).toMatchObject({
    alreadyExists: true,
    hiveId: book.id,
    stars: 7,
  });
  for (const change of [
    { review: "Missing review" },
    { stars: 9 },
    { owned: true },
    { finishedAt: "2026-01-01" },
    { status: "read" },
    { hiveId: "other" },
  ]) {
    expect(alreadySaved({ ...row, ...change }, ranked, viewer, saved)).toBeUndefined();
  }
  expect(alreadySaved(row, ranked, "did:plc:other", saved)).toBeUndefined();
  expect(
    alreadySaved(row, rankMatches(row, [book, { ...book, id: "another" }]), viewer, saved),
  ).toBeUndefined();
});

test("only safe rows offer matching or a revision-checked review", () => {
  expect(importAction(miss)).toBe("match");
  expect(importAction({ ...miss, reason: "update_error" })).toBe("match");
  expect(importAction(conflict)).toBe("inspect");
  expect(importAction({ ...conflict, canMatch: true })).toBe("match");
  expect(importAction({ ...conflict, reviewCid: "revision" })).toBe("review");
  expect(importAction({ ...conflict, reason: "repair_error", canMatch: true })).toBe("inspect");
});

test("start searching the active book immediately, never search inspection or review rows", () => {
  const render = (row: Parameters<typeof importAction>[0]) =>
    renderToString(
      <FailedRow
        row={row}
        onKeep={() => {}}
        onSaving={() => {}}
        onResolved={() => {}}
        onSkip={() => {}}
      />,
    );
  expect(render(miss)).toContain("Searching…");
  expect(render(miss)).not.toContain("Find this book");
  expect(render(miss)).toContain("Skip for now");
  expect(render(miss)).not.toContain("From your list");
  expect(render({ ...miss, reason: "update_error" })).toContain("Check My Books");
  expect(render(miss)).not.toContain("Add to My Books");
  expect(render(conflict)).not.toContain("Searching…");
  expect(render({ ...conflict, reviewCid: "revision" })).toContain("Add review only");
});

test("resume preserves the next book, skipped rows, and review-only safeguards", () => {
  const queue = [conflict, { ...conflict, reviewCid: "revision" }, miss];
  expect(
    readQueue(JSON.stringify([{ ...miss, review: "First<br/><br/>Last" }])).list[0]?.review,
  ).toBe("First\n\nLast");
  expect(readQueue(JSON.stringify(queue))).toEqual({ list: queue, total: 3 });
  expect(readQueue(JSON.stringify({ list: queue, total: 20 }))).toEqual({ list: queue, total: 20 });
  expect(readQueue(JSON.stringify({ list: queue, total: 1 })).total).toBe(3);
  for (const raw of [
    null,
    "broken",
    "{}",
    ...[
      { ...conflict, reason: null },
      { ...miss, success: true },
      { ...miss, author: null },
      { ...miss, review: {} },
      { ...conflict, canMatch: "false" },
    ].map((row) => JSON.stringify([row])),
  ]) {
    expect(readQueue(raw).list).toEqual([]);
  }
});

test("matching progress includes automatic matches and reaches full on the last decision", () => {
  const meter = (left: number) => renderToString(<MatchingProgress total={20} left={left} />);
  expect(meter(5)).toContain("15 of 20 done");
  expect(meter(5)).toContain('aria-valuenow="75"');
  expect(meter(4)).toContain('aria-valuenow="80"');
  expect(meter(0)).toContain('aria-valuenow="100"');
});

test("the completed report does not repeat outdated worker counts after manual matches", () => {
  const html = renderToString(
    <ProgressCard
      progress={{ stage: "complete", current: 0, total: 330, message: "No match: 330" }}
      onImportMore={() => {}}
    />,
  );
  expect(html).not.toContain("No match: 330");
  expect(html).not.toContain("0/330");
  expect(html).toBe("");
});

test("the final report leads with the actual outcome and scopes resumed counts", () => {
  const report = (unchanged: number, resumed = false, added = 1) =>
    renderToString(
      <ImportOutcome
        added={added}
        existing={16}
        unchanged={unchanged}
        resumed={resumed}
        errors={false}
      />,
    );
  expect(report(1)).toContain("1 book added to My Books");
  expect(report(1)).toContain("16 books were already there.");
  expect(report(1)).toContain("You left 1 book unchanged.");
  expect(report(0, false, 0)).toContain("16 books were already in My Books");
  expect(report(0, true)).toContain("Since you came back:");
});

const starting: ProgressState = {
  stage: "starting",
  current: 0,
  total: 0,
  message: "Starting import...",
};

test("terminal import failure replaces running progress and offers retry without success or sharing", () => {
  const progress = progressAfterImportError(starting, {
    event: "import-error",
    stage: "error",
    error: "Choose a Goodreads CSV export.",
  });
  expect(progress?.stage).toBe("error");
  const html = renderToString(<ProgressCard progress={progress!} onImportMore={() => {}} />);
  expect(html).toContain("Import failed");
  expect(html).toContain("Choose a Goodreads CSV export.");
  expect(html).toContain("Try again");
  expect(html).not.toContain("animate-spin");
  expect(html).not.toContain("Starting import");
  expect(html).not.toContain("Import complete");
  expect(html).not.toContain("bsky.app");
});

test("a rate limit explains how to finish later without suggesting an immediate retry", () => {
  for (const retryAt of [undefined, Date.now() + 3600000]) {
    const progress = progressAfterImportError(starting, {
      event: "import-error",
      stage: "error",
      code: "rate_limited",
      retryAt,
      error: "limited",
    });
    const html = renderToString(<ProgressCard progress={progress!} onImportMore={() => {}} />);
    expect(html).toContain("temporary limit");
    expect(html).toContain("upload the same file again");
    expect(html).toContain(retryAt ? new Date(retryAt).toLocaleString() : "Come back later");
    expect(html).not.toContain("Try again");
    expect(html).not.toContain("animate-spin");
  }
});

test("per-book uploading errors preserve running progress", () => {
  const saving: ProgressState = { stage: "saving", current: 3, total: 10, uploadedCount: 2 };
  expect(
    progressAfterImportError(saving, {
      event: "import-error",
      stage: "uploading",
      error: "One book failed",
    }),
  ).toBe(saving);
  expect(
    progressAfterImportError(saving, { event: "import-error", error: "One book failed" }),
  ).toBe(saving);
});

test("a saved edit follows the stored value, a refused one goes back, and a newer one stays", () => {
  const row = {
    success: true,
    hiveId: "bk_emma",
    title: "Emma",
    authors: "Jane Austen",
    status: "reading",
    stars: 8,
  } as Parameters<typeof settleRowEdit>[0];
  const edited = { ...row, stars: 4 };
  expect(settleRowEdit(edited, { stars: 4 }, { stars: 4 }).stars).toBe(4);
  expect(settleRowEdit(edited, { stars: 4 }, row)).toEqual(row);
  expect(settleRowEdit({ ...row, stars: 10 }, { stars: 4 }, row).stars).toBe(10);
});
