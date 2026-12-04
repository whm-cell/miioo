import { dramaId, dramaItems, dramaRevision, readDrama, writeDrama } from './dramaRequest.js';

const STYLES = '/api/v1/visual-styles';

export async function apiGetVisualStyles({ signal } = {}) {
  return dramaItems(await readDrama(STYLES, {}, signal));
}

export function apiCreateUserStyle({ requestId = crypto.randomUUID(), name, profile, signal }) {
  return writeDrama(STYLES, 'POST', { requestId: dramaId(requestId), name, profile }, signal);
}

export function apiUpdateUserStyle(styleId, { baseRevision, name, profile, signal }) {
  return writeDrama(`${STYLES}/${dramaId(styleId)}`, 'PATCH', {
    baseRevision: dramaRevision(baseRevision), name, profile,
  }, signal);
}

export function apiDeleteUserStyle(styleId, { baseRevision, signal }) {
  return writeDrama(`${STYLES}/${dramaId(styleId)}`, 'DELETE', {
    baseRevision: dramaRevision(baseRevision),
  }, signal);
}
