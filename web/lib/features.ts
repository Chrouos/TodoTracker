/** Planned features that stay hidden until the backend is deployed and secured. */
export const FEATURES = {
  workNoteImagesAndSharing: false,
} as const;

/**
 * 這些 API 用 service role key 存取 Supabase，還沒有任何登入檢查。
 * 功能關閉時一律回 404，避免部署後被直接呼叫。
 */
export function featureDisabled(): Response {
  return Response.json({ error: 'not_found' }, { status: 404 });
}
