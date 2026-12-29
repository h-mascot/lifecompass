// Calendar arithmetic uses ISO days throughout. A missing entry is never a missed session.
const day = 86400000;
export const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const offset = (date, n) => iso(Date.parse(date) + n * day);
export const quarter = (date) =>
  date.slice(0, 4) + "-Q" + Math.ceil(Number(date.slice(5, 7)) / 3);
export function active(g, date) {
  return (
    !g.period ||
    g.period === (g.level === "quarter" ? quarter(date) : date.slice(0, 4))
  );
}
export function credits(goals, entry) {
  const ids = new Set(entry.goalIds || []);
  for (const g of goals) if (ids.has(g.id) && g.parentId) ids.add(g.parentId);
  return ids;
}
