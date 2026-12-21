import {
  activeToolbarState,
  formatSourceSelection,
  renderMarkdown,
  toggleTaskSource,
} from '../../shared/markdown/index.js';

export type { SourceCommand } from '../../shared/markdown/index.js';

export type MarkdownRenderOptions = {
  interactiveTasks?: boolean;
};

export { activeToolbarState, formatSourceSelection, renderMarkdown, toggleTaskSource };

/** Compatibility entry point for existing Web Markdown previews. */
export function markdownToHtml(markdown: string, options?: MarkdownRenderOptions): string {
  return renderMarkdown(markdown, options);
}
