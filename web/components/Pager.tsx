/** 上一頁／下一頁；只有一頁時不顯示 */
export default function Pager({ label, page, pageCount, onChange }: {
  label: string; page: number; pageCount: number; onChange: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  return (
    <nav className="pager" aria-label={`${label}分頁`}>
      <button type="button" className="btn-sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>上一頁</button>
      <span>第 {page} / {pageCount} 頁</span>
      <button type="button" className="btn-sm" disabled={page >= pageCount} onClick={() => onChange(page + 1)}>下一頁</button>
    </nav>
  );
}
