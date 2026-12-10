-- Todo 預估工時（分鐘）。null 代表沒有預估；上限 1000 小時，與 extension 的 normalizeEstimateMinutes 一致。
alter table tasks
  add column if not exists estimate_minutes integer
    check (estimate_minutes is null or estimate_minutes between 1 and 60000);
