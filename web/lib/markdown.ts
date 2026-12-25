function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char));
}

// 程式碼與連結先換成佔位符，粗體／斜體才不會改到網址或程式碼裡的 _ 和 *
function inline(value: string): string {
  const kept: string[] = [];
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
  const restore = (text: string): string => text.replace(/\u0000(\d+)\u0000/g, (_, i) => restore(kept[Number(i)]));
  const text = escapeHtml(value.replace(/\u0000/g, ''))
    .replace(/`([^`\n]+)`/g, (_, code: string) => keep(`<code>${code}</code>`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)\u0000]+)\)/g, (_, label: string, url: string) =>
      keep(`<a href="${url}" target="_blank" rel="noreferrer">${emphasis(label)}</a>`));
  return restore(emphasis(text));
}

function emphasis(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const output: string[] = [];
  let paragraph: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let code: string[] | null = null;

  const flushParagraph = () => { if (paragraph.length) { output.push(`<p>${paragraph.map(inline).join('<br />')}</p>`); paragraph = []; } };
  const flushList = () => { if (list) { output.push(`</${list}>`); list = null; } };
  const flushCode = () => { if (code) { output.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`); code = null; } };

  for (const line of lines) {
    if (line.trim().startsWith('```')) { if (code) flushCode(); else { flushParagraph(); flushList(); code = []; } continue; }
    if (code) { code.push(line); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) { flushParagraph(); flushList(); const level = heading[1].length; output.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
    const unordered = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (unordered || ordered) { flushParagraph(); const next = unordered ? 'ul' : 'ol'; if (list !== next) { flushList(); list = next; output.push(`<${list}>`); } output.push(`<li>${inline((unordered ?? ordered)![1])}</li>`); continue; }
    if (/^>\s?/.test(line)) { flushParagraph(); flushList(); output.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`); continue; }
    if (!line.trim()) { flushParagraph(); continue; } // 項目之間可以空行，清單不中斷
    flushList();
    paragraph.push(line);
  }
  flushCode(); flushParagraph(); flushList();
  return output.join('');
}
