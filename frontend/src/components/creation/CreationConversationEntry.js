/** Local navigation metadata only; no server conversations or media stored here. */
export function conversationDay(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function createConversationEntry(ownerId, storage, now = () => new Date(), uuid = () => crypto.randomUUID()) {
  const key = JSON.stringify(['creation-entry-v1', String(ownerId)]);
  const read = () => { try { return JSON.parse(storage.getItem(key)); } catch { return null; } };
  const write = (entry) => { try { storage.setItem(key, JSON.stringify(entry)); } catch { /* local persistence is optional */ } return entry; };
  return {
    enter() {
      const old = read();
      const day = conversationDay(now());
      if (old?.day === day && old.temporaryKey && ['image', 'video', 'dubbing'].includes(old.genType)) return old;
      return write({ day, sessionId: null, temporaryKey: 'temporary:' + uuid(), genType: 'image', expiredTemporaryKey: old?.temporaryKey || null });
    },
    remember(entry) { return write({ ...entry, day: conversationDay(now()), expiredTemporaryKey: null }); },
    fresh() { return write({ day: conversationDay(now()), sessionId: null, temporaryKey: 'temporary:' + uuid(), genType: 'image' }); },
  };
}
