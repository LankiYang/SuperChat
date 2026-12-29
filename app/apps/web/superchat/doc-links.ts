const docPath = /^\/d\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/i;
export function documentRoute(path = location.pathname) {
  return docPath.exec(path)?.[1]?.toLowerCase();
}
export const teamURL = (id: string) => `${location.origin}/d/${id}`;
export const guideURL = (id: string) => `${teamURL(id)}/agent`;
export const apiURL = (id: string) => `${location.origin}/api/v1/documents/${id}`;

export function address(id?: string, replace = false) {
  if (documentRoute() === id) return;
  const path = id ? `/d/${id}` : "/";
  if (replace || !id) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
}
