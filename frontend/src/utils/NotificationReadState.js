export const notificationKey = (item) => `${item.kind}:${item.id}`;

export function mergeConfirmedReads(items, confirmed) {
  return items.map(item => confirmed.has(notificationKey(item)) ? { ...item, isRead: true } : item);
}
