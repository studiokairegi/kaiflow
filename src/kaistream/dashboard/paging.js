// Donations list paging. Offset paging (range(50, 99)) shifts when a donation arrives between two pages, which showed a row twice while
// the creator was live. Instead: ask for rows at or before the oldest row already shown, and merge by id.
export const PAGE = 50;

// Newest first; ties on created_at broken by id so the order is total and stable. created_at strings come from Postgres in one format
// (UTC, trailing zeros dropped), for which plain string comparison is also numeric comparison.
export function compareDesc(a, b) {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

// Union by id, `incoming` winning (so a status change shows), sorted newest first. Never produces two rows with the same id.
export function mergeRows(existing, incoming) {
  const byId = new Map();
  for (const r of existing || []) byId.set(r.id, r);
  for (const r of incoming || []) byId.set(r.id, r);
  return [...byId.values()].sort(compareDesc);
}

// The created_at to pass to `.lte('created_at', cursor)` for the next page: the oldest row shown, or null when nothing is shown yet.
export const nextCursor = (rows) => (rows && rows.length ? rows[rows.length - 1].created_at : null);
