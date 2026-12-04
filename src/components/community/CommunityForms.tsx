'use client';

import React, { useActionState } from 'react';
import { createPost, createReply, reportPost, reportReply, editPost, editReply } from '@/actions/community';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { AlertCircle, CheckCircle2, Send, Flag } from 'lucide-react';

type ActionState = { error?: string; success?: string } | null;

function StateMessage({ state }: { state: ActionState }) {
  if (!state) return null;
  if (state.error) {
    return (
      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>{state.error}</span>
      </div>
    );
  }
  if (state.success) {
    return (
      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span>{state.success}</span>
      </div>
    );
  }
  return null;
}

/** Start a new discussion in a course community (talk must be on). */
export function PostComposer({ courseId }: { courseId: string }) {
  const [state, formAction, isPending] = useActionState(createPost, null as ActionState);

  return (
    <Card className="border border-[#D5E1ED] bg-white">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-bold text-jpdark">Start a discussion</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-3">
          <input type="hidden" name="courseId" value={courseId} />
          <div className="space-y-1.5">
            <Label htmlFor="post-title">Title</Label>
            <Input
              id="post-title"
              name="title"
              required
              maxLength={200}
              placeholder="Ask a question or start a discussion…"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="post-body">Message</Label>
            <Textarea
              id="post-body"
              name="body"
              rows={4}
              required
              maxLength={5000}
              placeholder="Share your question, idea or answer with your classmates…"
            />
          </div>
          <StateMessage state={state} />
          <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-1.5">
            <Send className="h-3.5 w-3.5" />
            <span>{isPending ? 'Posting…' : 'Post Discussion'}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Reply to one post (hidden entirely when the post is locked). Pass parentReplyId + parentAuthorName to reply to a reply (one level max). */
export function ReplyComposer({
  postId,
  courseId,
  parentReplyId,
  parentAuthorName,
}: {
  postId: string;
  courseId: string;
  parentReplyId?: string | null;
  parentAuthorName?: string | null;
}) {
  const [state, formAction, isPending] = useActionState(createReply, null as ActionState);

  return (
    <Card className="border border-[#D5E1ED] bg-white">
      <CardContent className="pt-5">
        <form action={formAction} className="space-y-3">
          <input type="hidden" name="postId" value={postId} />
          <input type="hidden" name="courseId" value={courseId} />
          {parentReplyId && <input type="hidden" name="parentReplyId" value={parentReplyId} />}
          <div className="space-y-1.5">
            <Label htmlFor={parentReplyId ? `reply-body-${parentReplyId}` : 'reply-body'}>
              {parentReplyId ? `Reply to ${parentAuthorName || 'this reply'}` : 'Your reply'}
            </Label>
            <Textarea
              id={parentReplyId ? `reply-body-${parentReplyId}` : 'reply-body'}
              name="body"
              rows={3}
              required
              maxLength={5000}
              placeholder={parentReplyId ? 'Write your reply…' : 'Write your reply…'}
            />
          </div>
          <StateMessage state={state} />
          <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-1.5">
            <Send className="h-3.5 w-3.5" />
            <span>{isPending ? 'Posting…' : 'Post Reply'}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Edit your own post (title + body). Allowed after replies exist and on locked posts. */
export function EditPostForm({
  postId,
  courseId,
  initialTitle,
  initialBody,
  onDone,
}: {
  postId: string;
  courseId: string;
  initialTitle: string;
  initialBody: string;
  onDone: () => void;
}) {
  const [state, formAction, isPending] = useActionState(editPost, null as ActionState);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="postId" value={postId} />
      <input type="hidden" name="courseId" value={courseId} />
      <div className="space-y-1.5">
        <Label htmlFor={`edit-post-title-${postId}`}>Title</Label>
        <Input id={`edit-post-title-${postId}`} name="title" required maxLength={200} defaultValue={initialTitle} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`edit-post-body-${postId}`}>Message</Label>
        <Textarea id={`edit-post-body-${postId}`} name="body" rows={4} required maxLength={5000} defaultValue={initialBody} />
      </div>
      <p className="text-[11px] text-jpmuted">
        Formatting: **bold**, *italic*, `code`, lists, links and &gt; quotes are supported.
      </p>
      <StateMessage state={state} />
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-5 font-bold">
          {isPending ? 'Saving…' : 'Save Changes'}
        </Button>
        <button type="button" onClick={onDone} className="text-[11px] font-semibold text-slate-500 hover:text-jpdark">
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Edit your own reply (body only). */
export function EditReplyForm({
  replyId,
  postId,
  courseId,
  initialBody,
  onDone,
}: {
  replyId: string;
  postId: string;
  courseId: string;
  initialBody: string;
  onDone: () => void;
}) {
  const [state, formAction, isPending] = useActionState(editReply, null as ActionState);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="replyId" value={replyId} />
      <input type="hidden" name="postId" value={postId} />
      <input type="hidden" name="courseId" value={courseId} />
      <div className="space-y-1.5">
        <Label htmlFor={`edit-reply-body-${replyId}`}>Reply</Label>
        <Textarea id={`edit-reply-body-${replyId}`} name="body" rows={3} required maxLength={5000} defaultValue={initialBody} />
      </div>
      <StateMessage state={state} />
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-5 font-bold">
          {isPending ? 'Saving…' : 'Save Changes'}
        </Button>
        <button type="button" onClick={onDone} className="text-[11px] font-semibold text-slate-500 hover:text-jpdark">
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Report a post or reply to the course moderators. The reason is
 * required; the report notifies the course instructor + admins.
 */
export function ReportForm({
  kind,
  targetId,
  courseId,
}: {
  kind: 'post' | 'reply';
  targetId: string;
  courseId: string;
}) {
  const action = kind === 'post' ? reportPost : reportReply;
  const [state, formAction, isPending] = useActionState(action, null as ActionState);
  const [open, setOpen] = React.useState(false);

  if (state?.success) {
    return (
      <span className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span>Reported</span>
      </span>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-[11px] font-semibold text-slate-500 hover:text-red-600 flex items-center gap-1"
      >
        <Flag className="h-3.5 w-3.5" />
        <span>Report</span>
      </button>
    );
  }

  return (
    <form action={formAction} className="space-y-2 w-full">
      {kind === 'post' ? (
        <input type="hidden" name="postId" value={targetId} />
      ) : (
        <input type="hidden" name="replyId" value={targetId} />
      )}
      <input type="hidden" name="courseId" value={courseId} />
      <Input
        name="reason"
        required
        maxLength={500}
        placeholder="Why are you reporting this? (required)"
        className="text-xs"
      />
      <StateMessage state={state} />
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={isPending} variant="outline" className="text-[11px] py-1.5 px-3 font-bold">
          {isPending ? 'Sending…' : 'Send report'}
        </Button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-[11px] font-semibold text-slate-500 hover:text-jpdark"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
