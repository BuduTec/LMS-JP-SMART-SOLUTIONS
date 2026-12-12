import React from 'react';
import Link from 'next/link';

interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  basePath: string;
  extraParams?: Record<string, string | undefined>;
}

export function parsePageParam(rawPage?: string): number {
  // Strict integer only ('2abc' / '2.9' fall back to 1), capped so a
  // hand-edited huge page cannot produce an absurd PostgREST offset.
  if (!rawPage || !/^\d+$/.test(rawPage)) return 1;
  const n = Number.parseInt(rawPage, 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 10000) : 1;
}

export function Pagination({
  currentPage,
  totalItems,
  pageSize,
  basePath,
  extraParams,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  // Out-of-range page (stale bookmark / deletions): still render the
  // control so the empty state is not a dead end.
  if (totalPages <= 1 && currentPage <= 1) return null;

  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const buildHref = (page: number) => {
    const params = new URLSearchParams();
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        if (v) params.set(k, v);
      }
    }
    if (page > 1) params.set('page', String(page));
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  return (
    <div className="flex items-center justify-between gap-4 pt-3 text-xs">
      <div>
        {safePage > 1 ? (
          <Link
            href={buildHref(currentPage > totalPages ? totalPages : safePage - 1)}
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-bold text-jpblue hover:bg-slate-50"
          >
            ← Previous
          </Link>
        ) : (
          <span className="inline-flex items-center rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5 font-bold text-slate-400">
            ← Previous
          </span>
        )}
      </div>

      <span className="text-[11px] font-medium text-jpmuted">
        Page {currentPage > totalPages ? `${currentPage} (beyond last)` : safePage} of {totalPages} ({totalItems} total)
      </span>

      <div>
        {safePage < totalPages ? (
          <Link
            href={buildHref(safePage + 1)}
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-bold text-jpblue hover:bg-slate-50"
          >
            Next →
          </Link>
        ) : (
          <span className="inline-flex items-center rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5 font-bold text-slate-400">
            Next →
          </span>
        )}
      </div>
    </div>
  );
}
