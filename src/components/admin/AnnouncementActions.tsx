'use client';

import React, { useTransition } from 'react';
import toast from 'react-hot-toast';
import {
  deleteAnnouncement,
  publishAnnouncementNow,
  setAnnouncementArchived,
  setAnnouncementPinned,
  unpublishAnnouncement,
} from '@/actions/announcements';
import { Button } from '@/components/ui/button';
import { EyeOff, Megaphone, Pin, Archive, Trash2 } from 'lucide-react';

/**
 * Per-announcement management buttons on the admin list. Delete asks
 * for confirmation first (spec §2.4: delete with a safeguard).
 */
export function AnnouncementActions({
  id,
  isPinned,
  isArchived,
  published,
}: {
  id: string;
  isPinned: boolean;
  isArchived: boolean;
  published: boolean;
}) {
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const [isPending, startTransition] = useTransition();

  const runAction = (fn: () => Promise<{ error?: string; success?: string } | undefined>) => {
    startTransition(async () => {
      try {
        const res = await fn();
        if (res?.error) {
          toast.error(res.error);
          return;
        }
        if (res?.success) {
          toast.success(res.success);
        }
        setConfirmingDelete(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Action failed.');
      }
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {!published && (
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => runAction(() => publishAnnouncementNow(id))}
          className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1"
        >
          <Megaphone className="h-3.5 w-3.5" />
          <span>Publish now</span>
        </Button>
      )}
      {published && (
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => runAction(() => unpublishAnnouncement(id))}
          className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1"
        >
          <EyeOff className="h-3.5 w-3.5" />
          <span>Unpublish</span>
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={isPending}
        onClick={() => runAction(() => setAnnouncementPinned(id, !isPinned))}
        className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1"
      >
        <Pin className="h-3.5 w-3.5" />
        <span>{isPinned ? 'Unpin' : 'Pin'}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={isPending}
        onClick={() => runAction(() => setAnnouncementArchived(id, !isArchived))}
        className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1"
      >
        <Archive className="h-3.5 w-3.5" />
        <span>{isArchived ? 'Unarchive' : 'Archive'}</span>
      </Button>
      {confirmingDelete ? (
        <span className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => runAction(() => deleteAnnouncement(id))}
            className="text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
          >
            Confirm delete
          </Button>
          <button
            type="button"
            disabled={isPending}
            onClick={() => setConfirmingDelete(false)}
            className="text-[11px] font-semibold text-slate-500 hover:text-jpdark"
          >
            Cancel
          </button>
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => setConfirmingDelete(true)}
          className="text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700 flex items-center gap-1"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Delete</span>
        </Button>
      )}
    </div>
  );
}
