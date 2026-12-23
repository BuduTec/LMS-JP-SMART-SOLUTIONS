'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { createBlogPreviewUrl } from '@/actions/blog';

export function BlogPreviewButton({ id, className }: { id: string; className?: string }) {
  const [loading, setLoading] = useState(false);

  async function openPreview() {
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    setLoading(true);
    try {
      const url = await createBlogPreviewUrl(id);
      if (win) win.location.href = url;
      else window.location.href = url;
    } catch (err) {
      win?.close();
      toast.error(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      disabled={loading}
      onClick={openPreview}
      className={className ?? 'font-bold text-jpblue hover:underline disabled:opacity-50'}
    >
      {loading ? 'Opening...' : 'Preview'}
    </button>
  );
}
