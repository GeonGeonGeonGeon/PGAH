const PATHS = {
  home: <path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  inbox: <path d="M3 13l3-9h12l3 9v7H3zM3 13h5l2 3h4l2-3h5" />,
  doc: <path d="M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h8" />,
  train: <><rect x="5" y="3" width="14" height="14" rx="3" /><path d="M5 10.5h14M9 14h.01M15 14h.01M8.5 17L6 21M15.500 17l2.500 4" /></>,
  chart: <path d="M3 20.5h18M6.5 16.5v-5M12 16.5v-12M17.5 16.5v-8" />,
  gear: <><circle cx="12" cy="12" r="3.2" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" /></>,
  clip: <path d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4L14.5 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l5 5" /></>,
  left: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>,
  right: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>,
  restart: <path d="M20 12a8 8 0 1 1-2.4-5.7M20 3v5h-5" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.4" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  folder: <path d="M3 6h6l2 2h10v11H3z" />,
};
export const Icon = ({ name, size = 17 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
);
