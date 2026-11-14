interface OrderState { status: string; promisedDate?: string }
const CLOSED_STATES = new Set(['fulfilled', 'closed', 'cancelled', 'historical_executed']);
export function isOpenConfirmedOrder(order: OrderState): boolean {
  return order.status !== 'draft' && !CLOSED_STATES.has(order.status);
}
export function isOverdueDraft(order: OrderState, today = new Date().toISOString().slice(0, 10)): boolean {
  if (order.status !== 'draft' || !/^\d{4}-\d{2}-\d{2}$/.test(order.promisedDate ?? '')) return false;
  const date = new Date(`${order.promisedDate}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === order.promisedDate && order.promisedDate! < today;
}
export function matchesOrderStatus(order: OrderState, status?: string): boolean {
  return status === 'open' ? isOpenConfirmedOrder(order)
    : status === 'draft_overdue' ? isOverdueDraft(order)
    : !status || order.status === status;
}
export function summarizeOrderWork(orders: OrderState[]) {
  return { open: orders.filter(isOpenConfirmedOrder).length,
    drafts: orders.filter(order => order.status === 'draft').length,
    overdueDrafts: orders.filter(order => isOverdueDraft(order)).length };
}
