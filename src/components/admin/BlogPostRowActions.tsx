'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { cloneBlogPost, deleteBlogPost, transitionBlogPost } from '@/actions/blog';
import {
  BLOG_STATUS_LABELS,
  allowedBlogTargets,
  blogCapability,
  type BlogStatus,
} from '@/lib/blog-admin';

/**
 * List row actions: clone, workflow transitions, trash/restore and
 * permanent delete. Which buttons render follows the same permission
 * matrix the server enforces (admin = Editor, super_admin = Publisher).
 */
export function BlogPostRowActions({
  id,
  title,
  status,
  role,
}: {
  id: string;
  title: string;
  status: BlogStatus;
  role: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const capability = blogCapability(role);
  const targets = allowedBlogTargets(capability, status).filter(
    (target) => target !== status
  );

  async function run(action: () => Promise<string>) {
    setBusy(true);
    try {
      const message = await action();
      toast.success(message);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }

  const buttonClass =
    'min-h-[44px] px-1 text-sm font-bold text-jpblue hover:underline disabled:opacity-50';

  return (
    <span className="inline-flex flex-wrap items-center gap-x-3">
      {status !== 'trash' && (
        <button
          type="button"
          disabled={busy}
          className={buttonClass}
          onClick={() =>
            run(async () => {
              const clone = await cloneBlogPost(id);
              clone.warnings.forEach((warning) =>
                toast(warning, { duration: 9000 })
              );
              router.push(`/admin/blog/${clone.id}`);
              return `Cloned as draft /blog/${clone.slug}.`;
            })
          }
        >
          Clone
        </button>
      )}
      {targets.map((target) => (
        <button
          key={target}
          type="button"
          disabled={busy}
          className={
            target === 'trash'
              ? 'min-h-[44px] px-1 text-sm font-bold text-red-600 hover:underline disabled:opacity-50'
              : buttonClass
          }
          onClick={() => {
            if (
              target === 'trash' &&
              !window.confirm(`Move "${title}" to Trash? It can be restored from Trash.`)
            ) {
              return;
            }
            if (target === 'scheduled') {
              toast('Open the post to set the schedule date, then save as Scheduled.');
              router.push(`/admin/blog/${id}`);
              return;
            }
            void run(async () => {
              await transitionBlogPost(id, target);
              return target === 'trash'
                ? 'Moved to Trash.'
                : status === 'trash'
                  ? 'Restored to Draft.'
                  : `Moved to ${BLOG_STATUS_LABELS[target]}.`;
            });
          }}
        >
          {target === 'trash'
            ? 'Trash'
            : status === 'trash' && target === 'draft'
              ? 'Restore'
              : target === 'published'
                ? 'Publish'
                : target === 'in_review'
                  ? status === 'draft'
                    ? 'Submit for review'
                    : 'Send back to review'
                  : `Move to ${BLOG_STATUS_LABELS[target]}`}
        </button>
      ))}
      {status === 'trash' && capability === 'publisher' && (
        <button
          type="button"
          disabled={busy}
          className="min-h-[44px] px-1 text-sm font-bold text-red-600 hover:underline disabled:opacity-50"
          onClick={() => {
            if (
              !window.confirm(
                `Delete "${title}" permanently? This cannot be undone.`
              )
            ) {
              return;
            }
            void run(async () => {
              await deleteBlogPost(id);
              return 'Deleted permanently.';
            });
          }}
        >
          Delete permanently
        </button>
      )}
    </span>
  );
}
