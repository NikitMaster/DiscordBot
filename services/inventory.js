'use strict';
// Инвентарь: массив [{id, qty}]. Старые записи вида {name, qty} (без id) сохраняются как есть и не используются в бою.
const MAX_STACKS = 40;
const count = (view, id) => (view.inventory || []).filter(x => x.id === id).reduce((a, x) => a + (x.qty || 1), 0);
function add(view, id, qty = 1) {
  view.inventory = view.inventory || [];
  const row = view.inventory.find(x => x.id === id);
  if (row) row.qty = (row.qty || 1) + qty;
  else if (view.inventory.length < MAX_STACKS) view.inventory.push({ id, qty });
  else return false;
  return true;
}
function take(view, id, qty = 1) {
  const row = (view.inventory || []).find(x => x.id === id);
  if (!row || (row.qty || 1) < qty) return false;
  row.qty = (row.qty || 1) - qty;
  if (row.qty <= 0) view.inventory = view.inventory.filter(x => x !== row);
  return true;
}
const compact = inv => (inv || []).map(x => (x.id ? { id: x.id, qty: x.qty || 1 } : x));
module.exports = { count, add, take, compact, MAX_STACKS };
