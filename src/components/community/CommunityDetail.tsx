'use client';

import React from 'react';
import { EditPostForm, EditReplyForm, ReplyComposer } from '@/components/community/CommunityForms';
import { Button } from '@/components/ui/button';
import { Pencil, Reply } from 'lucide-react';

/** "Edit" toggle for your own post (title + body). */
export function EditPostToggle({
  postId,
  courseId,
  title,
  body,
}: {
  postId: string;
  courseId: string;
  title: string;
  body: string;
}) {
  const [editing, setEditing] = React.useState(false);
  if (!editing) {
    return (
      <Button
        type="button"
        variant="outline"
        onClick={() => setEditing(true)}
        className="text-[11px] py-1.5 px-3 font-bold flex items-center gap-1"
      >
        <Pencil className="h-3.5 w-3.5" />
        <span>Edit post</span>
      </Button>
    );
  }
  return (
    <div className="w-full">
      <EditPostForm
        postId={postId}
        courseId={courseId}
        initialTitle={title}
        initialBody={body}
        onDone={() => setEditing(false)}
      />
    </div>
  );
}

/** "Edit" toggle for your own reply (body only). */
export function EditReplyToggle({
  replyId,
  postId,
  courseId,
  body,
}: {
  replyId: string;
  postId: string;
  courseId: string;
  body: string;
}) {
  const [editing, setEditing] = React.useState(false);
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="text-[11px] font-semibold text-slate-500 hover:text-jpdark flex items-center gap-1"
      >
        <Pencil className="h-3.5 w-3.5" />
        <span>Edit</span>
      </button>
    );
  }
  return (
    <div className="w-full">
      <EditReplyForm
        replyId={replyId}
        postId={postId}
        courseId={courseId}
        initialBody={body}
        onDone={() => setEditing(false)}
      />
    </div>
  );
}

/** "Reply" toggle under a top-level reply (threaded, one level max). */
export function ReplyToReply({
  postId,
  courseId,
  parentReplyId,
  parentAuthorName,
}: {
  postId: string;
  courseId: string;
  parentReplyId: string;
  parentAuthorName: string;
}) {
  const [open, setOpen] = React.useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-[11px] font-semibold text-slate-500 hover:text-jpblue flex items-center gap-1"
      >
        <Reply className="h-3.5 w-3.5" />
        <span>Reply</span>
      </button>
    );
  }
  return (
    <div className="w-full pt-2">
      <ReplyComposer
        postId={postId}
        courseId={courseId}
        parentReplyId={parentReplyId}
        parentAuthorName={parentAuthorName}
      />
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="text-[11px] font-semibold text-slate-500 hover:text-jpdark mt-2"
      >
        Cancel
      </button>
    </div>
  );
}
