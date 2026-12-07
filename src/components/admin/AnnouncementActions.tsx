'use client';

import React from 'react';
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

  return (
    <div className="flex flex-wrap items-center gap-2">
      {!published && (
        <form action={async () => { await publishAnnouncementNow(id); }}>
          <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1">
            <Megaphone className="h-3.5 w-3.5" />
            <span>Publish now</span>
          </Button>
        </form>
      )}
      {published && (
        <form action={async () => { await unpublishAnnouncement(id); }}>
          <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1">
            <EyeOff className="h-3.5 w-3.5" />
            <span>Unpublish</span>
          </Button>
        </form>
      )}
      <form action={async () => { await setAnnouncementPinned(id, !isPinned); }}>
        <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1">
          <Pin className="h-3.5 w-3.5" />
          <span>{isPinned ? 'Unpin' : 'Pin'}</span>
        </Button>
      </form>
      <form action={async () => { await setAnnouncementArchived(id, !isArchived); }}>
        <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1">
          <Archive className="h-3.5 w-3.5" />
          <span>{isArchived ? 'Unarchive' : 'Archive'}</span>
        </Button>
      </form>
      {confirmingDelete ? (
        <span className="flex items-center gap-2">
          <form action={async () => { await deleteAnnouncement(id); }}>
            <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700">
              Confirm delete
            </Button>
          </form>
          <button
            type="button"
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
