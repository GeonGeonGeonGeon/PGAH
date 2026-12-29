// 주소의 # 뒤가 화면이다: #/ 홈, #/issue/12, #/issue/12/changes, #/md, #/usage, #/trains, #/settings
import { useSyncExternalStore } from 'react';

const parse = (hash) => {
  const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
  const [view, id, part] = path.split('/');
  const params = new URLSearchParams(query);
  if (view === 'issue' && Number(id)) return { view: part === 'changes' ? 'changes' : 'issue', id: Number(id), file: params.get('file') };
  if (view === 'md' || view === 'usage' || view === 'trains' || view === 'settings') return { view };
  return { view: 'home' };
};
let route = parse(location.hash);
const listeners = new Set();
addEventListener('hashchange', () => { route = parse(location.hash); for (const listener of listeners) listener(); });

const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
export const currentRoute = () => route;
export const useRoute = () => useSyncExternalStore(subscribe, currentRoute);
export const go = (path) => { if (location.hash !== `#${path}`) location.hash = path; };
export const issuePath = (id, part = '') => `/issue/${id}${part && `/${part}`}`;
