// src/components/common/Paged.tsx
//
// "20 at a time, with a count and a way to the rest" — the app's ONE answer to
// a long append-only log rendered inside a dialog.
//
// ⚠️ A CONFIG LIST PAGES TOO (owner's rule, "long lists are tables paged ten rows at a time"; architecture review
// 2026-10-31 round 12 #3). This header once argued that a config list (bindings, devices, people) wants only its
// first three and a count, any pager being friction — and "Show all" then dumped 412 entities at once.
// `useTruncated` (common/TruncatedList) keeps the first few and the count, and pages the rest through this file's
// arithmetic and its Pager; a log pages from its first row.
//
// ⚠️ WHAT WAS ACTUALLY WRONG BEFORE THIS FILE: there were FOUR mechanisms, not
// two. `useTruncated` (3 + Show all), UsagePanel's own pager (20 + prev/next),
// and two silent `slice(0, N)` caps — TelemetryPanel and ReadinessTab — that
// showed a prefix and gave no way to reach the rest and no hint that there WAS
// a rest. A cap with no affordance is not a small list; it is a list lying
// about its size.

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PAGE_ROWS, pageOf, clampPage, type PageView } from "./paging";
import { countOf } from "@/utils/countOf";
import Button from "@/components/common/Button";

// ⚠️ THE SIZES AND THE ARITHMETIC MOVED TO `paging.ts` (2.955.0), with the
// rival module `Pager.tsx` folded in — see that file's header. Re-exported so
// callers keep one import.
export { PAGE_CARDS } from "./paging";

/** The form open in a list, as its pages see it (fm/ListEditor): which row holds it, and a way out of that row, asked
 *  first while something is typed in it. */
export interface RowForm<T> {
  holds: (row: T) => boolean;
  leave: (act: () => void) => void;
}

/** ⚠️ A LIST THAT CHANGES BY ITSELF NEVER MOVES ITS READER (owner, 2027-01-01): an entry added or closed elsewhere sent
 *  every list back to its first page, and a form open on another page went with what was typed in it. The page stays
 *  (clamped when the list gets shorter), and follows the row whose form is open (`form`). `of`: what the list is about
 *  (the words searched, the month): another one starts again at the first page. */
export function usePaged<T>(rows: T[], size = PAGE_ROWS, { form, of }: { form?: RowForm<T>; of?: string } = {}): PageView<T> & {
  go: (to: number) => void;
  /** A row of this list holds the open form. */
  holding: boolean;
  /** `act`, which takes the rows away (another page, the fold, another month): asked first when one holds a form. */
  guarded: (act: () => void) => void;
} {
  const [chosen, setChosen] = useState({ pageNo: 0, of });
  const at = form ? rows.findIndex(form.holds) : -1;
  const pageNo = at >= 0 ? Math.floor(at / size) : chosen.of === of ? chosen.pageNo : 0;
  // kept, so the page stays where the form was once it closes
  if (pageNo !== chosen.pageNo || of !== chosen.of) setChosen({ pageNo, of });
  const guarded = (act: () => void) => (form && at >= 0 ? form.leave(act) : act());
  return {
    ...pageOf(rows, size, pageNo),
    go: (to) => guarded(() => setChosen({ pageNo: clampPage(to, rows.length, size), of })),
    holding: at >= 0,
    guarded,
  };
}

/**
 * Where the reader stands ("11–20 of 23") and the arrows, once there is more than a page.
 *
 * ⚠️ ONE PAGE SAYS ITS COUNT ONLY WHERE NOTHING ELSE DOES (owner, 2026-11-03: "remove all the redundant sub-text
 * mentioning how many items are included in each section … redundant with the number already appearing in the section
 * title"): a list under a title showing "(n)" passes no `unit`, and one page of it shows nothing here. A list whose
 * title has no count ("12 requests") passes its `unit` and keeps the line; two greyed arrows are furniture either way.
 */
export function Pager<T>({ paged, unit, children }: {
  paged: PageView<T> & { go: (to: number) => void };
  /** What a row IS, singular ("request", "event"), for the count of a list on one page: only for a list whose title
   *  shows no count. Pluralised naively, which is correct for every unit this app has. */
  unit?: string;
  /** Anything that belongs on the same row — an export button, typically. */
  children?: React.ReactNode;
}) {
  const { first, total, page, pageNo, lastPage, go } = paged;
  const many = lastPage > 0;
  if (!many && !unit && !children) return null;
  return (
    <div className="pager">
      <span className="muted">
        {many ? `${first}–${first + page.length - 1} of ${total}`
              : unit ? countOf(total, unit) : null}
      </span>
      <span className="pager-controls">
        {children}
        {many && (
          <>
            <Button disabled={pageNo === 0} onClick={() => go(pageNo - 1)} label="Previous Page">
              <ChevronLeft size={16} aria-hidden />
            </Button>
            <Button disabled={pageNo >= lastPage} onClick={() => go(pageNo + 1)} label="Next Page">
              <ChevronRight size={16} aria-hidden />
            </Button>
          </>
        )}
      </span>
    </div>
  );
}

/* ⚠️ `PagerCompact` IS NOT TRANSPLANTED. It exists on the agent branch for the
   briefings screens and wears a `.reports-pager` class this build has no rule
   for. Shipping it here would add dead code plus a dead selector, and the next
   reader would have to work out which of two pagers to reach for. `Pager` is
   the one this app uses. */
