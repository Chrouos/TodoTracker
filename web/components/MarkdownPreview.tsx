'use client';

import { markdownToHtml } from '@/lib/markdown';

type MarkdownPreviewProps = {
  value: string;
  className?: string;
};

export default function MarkdownPreview({ value, className = '' }: MarkdownPreviewProps) {
  if (!value.trim()) return <span className="markdown-empty">沒有筆記</span>;
  return (
    <div
      className={`markdown-preview ${className}`}
      dangerouslySetInnerHTML={{ __html: markdownToHtml(value) }}
    />
  );
}
