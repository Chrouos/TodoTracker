/** 還沒拿到擴充資料前的占位，免得各頁先閃一下空狀態或「找不到」 */
export default function Loading() {
  return <div className="empty" role="status">連線中…</div>;
}
