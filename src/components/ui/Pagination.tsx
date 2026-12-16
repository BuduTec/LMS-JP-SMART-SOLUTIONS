import React from 'react';
import Link from 'next/link';

interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  basePath: string;
  pageParam?: string;
  extraParams?: Record<string, string | undefined>;
  ariaLabel?: string;
}

export function parsePageParam(rawPage?: string): number {
  if (!rawPage || !/^\d+$/.test(rawPage)) return 1;
  const n = Number.parseInt(rawPage, 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 10000) : 1;
}

export function Pagination({
  currentPage,
  totalItems,
  pageSize,
  basePath,
  pageParam = 'page',
  extraParams,
  ariaLabel = 'Pagination',
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalPages <= 1 && currentPage <= 1) return null;

  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const buildHref = (page: number) => {
    const params = new URLSearchParams();
    if (extraParams) {
      for (const [k, v] of Object.entries(extraParams)) {
        // Never let a stale copy of this paginator's own page param in
        // extraParams survive into a page-1 link (where we omit it).
        if (v && k !== pageParam) params.set(k, v);
      }
    }
    if (page > 1) params.set(pageParam, String(page));
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  return (
    <nav aria-label={ariaLabel} className="flex items-center justify-between gap-4 pt-3 text-xs">
      <div>
        {safePage > 1 ? (
          <Link
            href={buildHref(currentPage > totalPages ? totalPages : safePage - 1)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-4 py-2 font-bold text-jpblue hover:bg-slate-50"
          >
            ← Previous
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-100 bg-slate-50 px-4 py-2 font-bold text-slate-400"
          >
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
            className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-4 py-2 font-bold text-jpblue hover:bg-slate-50"
          >
            Next →
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-100 bg-slate-50 px-4 py-2 font-bold text-slate-400"
          >
            Next →
          </span>
        )}
      </div>
    </nav>
  );
}
