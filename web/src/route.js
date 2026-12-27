// 주소의 # 뒤가 화면이다: #/ 홈, #/issue/12, #/issue/12/changes, #/md, #/settings
import { useSyncExternalStore } from 'react';

const parse = (hash) => {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const [view, id, part] = path.split('/');
  const params = new URLSearchParams(query);
  if (view === 'issue' && Number(id)) return { view: part === 'changes' ? 'changes' : 'issue', id: Number(id), file: params.get('file') };
  if (view === 'md' || view === 'settings') return { view };
  return { view: 'home' };
};
let route = parse(location.hash);
const listeners = new Set();
addEventListener('hashchange', () => { route = parse(location.hash); for (const listener of listeners) listener(); });

export const useRoute = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => route);
export const currentRoute = () => route;
export const go = (path) => { if (location.hash !== `#${path}`) location.hash = path; };
export const issuePath = (id, part = '') => `/issue/${id}${part && `/${part}`}`;
