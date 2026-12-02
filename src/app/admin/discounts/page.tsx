import React from 'react';
import Link from 'next/link';
import { createClient, getSupabaseConfig } from '@/lib/supabase/server';
import { formatCurrency, formatDate } from '@/lib/utils';
import { Plus, Percent, Trash2 } from 'lucide-react';
import { toggleDiscountCode, deleteDiscountCode } from '@/actions/discount';
import type { DiscountCodeRow } from '@/actions/discount';

export default async function AdminDiscountsPage() {
  const { isConfigured } = getSupabaseConfig();
  let codes: (DiscountCodeRow & { course?: { title: string } | null })[] = [];

  if (isConfigured) {
    try {
      const supabase = await createClient();
      const { data } = await supabase
        .from('discount_codes')
        .select('*, course:courses(title)')
        .order('created_at', { ascending: false });
      if (data && data.length > 0) {
        codes = data as unknown as (DiscountCodeRow & { course?: { title: string } | null })[];
      }
    } catch {
      // Table may not exist yet if the migration has not been applied.
      codes = [];
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Discount Sales Manager</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Create discount codes for sales and promotions. Codes apply at checkout and are validated server-side.
          </p>
        </div>
        <Link href="/admin/discounts/new" className="btn-primary text-xs py-2.5 px-5 font-bold flex items-center gap-1.5">
          <Plus className="h-4 w-4" />
          <span>Create Discount Code</span>
        </Link>
      </div>

      {codes.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <Percent className="h-8 w-8 text-jpblue mx-auto" />
          <h2 className="text-base font-bold text-jpdark mt-3">No discount codes yet</h2>
          <p className="text-xs text-jpmuted mt-1 max-w-md mx-auto">
            You have not created any discount codes. Create one to run a discount sale — percentage or a fixed
            amount off, for all courses or a single course, with optional usage limits and a validity window.
          </p>
          <Link href="/admin/discounts/new" className="btn-primary text-xs py-2.5 px-5 font-bold inline-flex items-center gap-1.5 mt-5">
            <Plus className="h-4 w-4" />
            <span>Create Discount Code</span>
          </Link>
        </div>
      ) : (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Code</th>
                <th className="p-4">Type</th>
                <th className="p-4">Value</th>
                <th className="p-4">Applies To</th>
                <th className="p-4">Uses</th>
                <th className="p-4">Valid Until</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right pr-5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {codes.map((code) => {
                const toggleAction = toggleDiscountCode.bind(null, code.id, !code.is_active);
                const deleteAction = deleteDiscountCode.bind(null, code.id);
                const expired = code.valid_until ? new Date(code.valid_until) < new Date() : false;
                const maxedOut = code.max_uses !== null && code.used_count >= code.max_uses;

                return (
                  <tr key={code.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="p-4 pl-5 font-bold text-jpdark">
                      <span className="px-2 py-1 rounded-md bg-slate-100 font-mono text-[11px] tracking-wide">
                        {code.code}
                      </span>
                    </td>
                    <td className="p-4 text-jpmuted capitalize">{code.discount_type}</td>
                    <td className="p-4 font-bold text-jpdark">
                      {code.discount_type === 'percentage'
                        ? `${Number(code.value)}% off`
                        : `${formatCurrency(Number(code.value), 'NGN')} off`}
                    </td>
                    <td className="p-4 text-jpmuted">
                      {code.applies_to === 'course'
                        ? code.course?.title || 'One course'
                        : 'All courses'}
                    </td>
                    <td className="p-4 text-jpmuted">
                      {code.used_count}
                      {code.max_uses !== null ? ` / ${code.max_uses}` : ' / ∞'}
                    </td>
                    <td className="p-4 text-jpmuted">
                      {code.valid_until ? formatDate(code.valid_until) : 'No expiry'}
                    </td>
                    <td className="p-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          code.is_active && !expired && !maxedOut
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {code.is_active ? (expired ? 'Expired' : maxedOut ? 'Used up' : 'Active') : 'Inactive'}
                      </span>
                    </td>
                    <td className="p-4 text-right pr-5 space-x-2">
                      <form action={toggleAction} className="inline-block">
                        <button
                          type="submit"
                          className={`text-[11px] font-bold px-3 py-1.5 rounded-full transition-colors ${
                            code.is_active
                              ? 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                              : 'bg-emerald-600 text-white hover:bg-emerald-700'
                          }`}
                        >
                          {code.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                      </form>
                      <form action={deleteAction} className="inline-block">
                        <button
                          type="submit"
                          className="text-[11px] font-bold px-3 py-1.5 rounded-full bg-rose-50 text-rose-700 hover:bg-rose-100 transition-colors inline-flex items-center gap-1"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Delete</span>
                        </button>
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
