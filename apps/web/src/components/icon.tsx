import type { CSSProperties, ReactElement } from 'react';

export type IconName =
  | 'home' | 'inbox' | 'work' | 'tasks' | 'star' | 'company' | 'contact'
  | 'doc' | 'docs' | 'box' | 'cube' | 'cart' | 'stock' | 'move'
  | 'catalog' | 'tag' | 'fx' | 'vat' | 'money' | 'chart' | 'invoice'
  | 'mail' | 'bell' | 'ticket' | 'book' | 'wiki'
  | 'search' | 'plus' | 'minus' | 'help' | 'settings' | 'lock' | 'check' | 'x'
  | 'refresh' | 'calendar' | 'clock' | 'sparkle' | 'send'
  | 'telegram' | 'whatsapp' | 'atSign' | 'pin' | 'flag'
  | 'eye' | 'edit' | 'link' | 'dollar' | 'alert' | 'drag' | 'history'
  | 'commandKey' | 'returnKey' | 'arrowRight' | 'arrowLeft'
  | 'chevronDown' | 'chevronRight' | 'chevronLeft' | 'caretRight'
  | 'more' | 'filter' | 'sort' | 'columns' | 'density' | 'export'
  | 'split' | 'user' | 'attach' | 'phone' | 'info';

interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

const PATHS: Record<IconName, ReactElement> = {
  home: <><path d="M4 11 12 4l8 7" /><path d="M6 10v9h12v-9" /></>,
  inbox: <><path d="M4 5h16v10H4z" /><path d="M4 11h5l1 2h4l1-2h5" /></>,
  work: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></>,
  tasks: <><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M8 9h8M8 13h5M8 17h8" /></>,
  star: <><path d="M12 3l2.5 5.5L20 9.5l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-1z" /></>,
  company: <><rect x="4" y="4" width="16" height="16" rx="1" /><path d="M9 4v16M15 4v16M4 9h5M4 14h5M15 9h5M15 14h5" /></>,
  contact: <><circle cx="12" cy="8" r="3.4" /><path d="M5 20c1-4 4-6 7-6s6 2 7 6" /></>,
  doc: <><path d="M7 3h8l4 4v14H7z" /><path d="M15 3v4h4" /><path d="M10 12h7M10 16h5" /></>,
  docs: <><path d="M8 2h7l4 4v13H8z" /><path d="M15 2v4h4" /><path d="M5 6v15h11" /></>,
  box: <><path d="M12 3l8 4v10l-8 4-8-4V7z" /><path d="M4 7l8 4 8-4M12 11v10" /></>,
  cube: <><path d="M12 2l9 5v10l-9 5-9-5V7z" /><path d="M3 7l9 5 9-5M12 12v10" /></>,
  cart: <><rect x="4" y="6" width="16" height="10" rx="1" /><path d="M8 6V4h8v2" /><path d="M8 16v3M16 16v3" /></>,
  stock: <><rect x="3" y="8" width="18" height="12" rx="1" /><path d="M7 8V4h10v4" /><path d="M3 14h18" /></>,
  move: <><path d="M4 8h10l-3-3M20 16H10l3 3" /></>,
  catalog: <><rect x="5" y="4" width="14" height="16" rx="1" /><path d="M9 8h6M9 12h6M9 16h4" /></>,
  tag: <><path d="M13 3H5v8l8 8 8-8z" /><circle cx="9" cy="9" r="1" /></>,
  fx: <><circle cx="12" cy="12" r="9" /><path d="M8 10h8M8 14h8" /><path d="M7 10l2-2M17 14l-2 2" /></>,
  vat: <><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M8 8l8 8M8 16l8-8" /></>,
  money: <><rect x="3" y="6" width="18" height="12" rx="1" /><circle cx="12" cy="12" r="2.5" /><path d="M6 9v6M18 9v6" /></>,
  chart: <><path d="M4 20V4" /><path d="M4 20h16" /><path d="M8 16v-5M12 16v-8M16 16v-3" /></>,
  invoice: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h4" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M3 6l9 7 9-7" /></>,
  bell: <><path d="M6 10a6 6 0 0112 0v4l1.5 2.5h-15L6 14z" /><path d="M10 19a2 2 0 004 0" /></>,
  ticket: <><path d="M3 7v3a2 2 0 010 4v3h18v-3a2 2 0 010-4V7z" /><path d="M14 7v10" /></>,
  book: <><path d="M4 4h12a4 4 0 014 4v12H8a4 4 0 01-4-4z" /><path d="M8 4v12" /></>,
  wiki: <><path d="M5 4h14v16H5z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  search: <><circle cx="11" cy="11" r="6" /><path d="M20 20l-4-4" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  minus: <><path d="M5 12h14" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 115 0c0 1.5-2.5 2-2.5 3.5" /><circle cx="12" cy="17" r=".6" fill="currentColor" /></>,
  chevronDown: <><path d="M6 9l6 6 6-6" /></>,
  chevronRight: <><path d="M9 6l6 6-6 6" /></>,
  chevronLeft: <><path d="M15 6l-6 6 6 6" /></>,
  caretRight: <><path d="M10 6l6 6-6 6" strokeWidth="2" /></>,
  more: <><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></>,
  filter: <><path d="M4 5h16l-6 8v6l-4-2v-4z" /></>,
  sort: <><path d="M7 5v14M3 15l4 4 4-4M17 19V5M13 9l4-4 4 4" /></>,
  columns: <><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M9 4v16M15 4v16" /></>,
  density: <><path d="M4 6h16M4 10h16M4 14h16M4 18h16" /></>,
  export: <><path d="M12 3v12M8 7l4-4 4 4" /><path d="M4 17v3h16v-3" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3v2M12 19v2M5 5l1.5 1.5M17.5 17.5L19 19M3 12h2M19 12h2M5 19l1.5-1.5M17.5 6.5L19 5" /></>,
  lock: <><rect x="5" y="11" width="14" height="9" rx="1" /><path d="M8 11V8a4 4 0 018 0v3" /></>,
  check: <><path d="M5 12l4 4 10-10" strokeWidth="2" /></>,
  x: <><path d="M6 6l12 12M18 6L6 18" strokeWidth="2" /></>,
  refresh: <><path d="M4 4v6h6" /><path d="M20 14a8 8 0 01-14.5 4" /><path d="M20 20v-6h-6" /><path d="M4 10a8 8 0 0114.5-4" /></>,
  calendar: <><rect x="4" y="6" width="16" height="14" rx="1" /><path d="M8 3v5M16 3v5M4 11h16" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  sparkle: <><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" /><path d="M19 16l.6 1.6L21 18l-1.4.4L19 20l-.6-1.6L17 18l1.4-.4z" /></>,
  send: <><path d="M4 12l16-8-6 18-2.5-7.5z" /><path d="M4 12l7.5 2.5" /></>,
  telegram: <><path d="M3 11l17-7-3 17-6-3-3 3v-4z" /><path d="M8 13l8-5" /></>,
  whatsapp: <><path d="M4 20l1.5-4A8 8 0 1120 12a8 8 0 01-12 6.8z" /><path d="M9 10c0 3 2 5 5 5l1-2-2-1-1 1a4 4 0 01-2-2l1-1-1-2-2 1z" /></>,
  atSign: <><circle cx="12" cy="12" r="4" /><path d="M16 12v2a3 3 0 006 0v-2a9 9 0 10-3 6.7" /></>,
  pin: <><path d="M12 3l4 4-2 2v4l-3 3-3-3V9l-2-2z" /><path d="M12 16v5" /></>,
  flag: <><path d="M5 21V4h11l-2 4 2 4H5" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></>,
  edit: <><path d="M4 20h4L20 8l-4-4L4 16z" /></>,
  link: <><path d="M10 14a4 4 0 010-6l2-2a4 4 0 016 6l-1 1" /><path d="M14 10a4 4 0 010 6l-2 2a4 4 0 01-6-6l1-1" /></>,
  dollar: <><path d="M12 3v18" /><path d="M17 7a4 4 0 00-4-2h-2a3 3 0 000 6h2a3 3 0 010 6h-2a4 4 0 01-4-2" /></>,
  alert: <><path d="M12 3l10 17H2z" /><path d="M12 10v5" /><circle cx="12" cy="18" r=".8" fill="currentColor" stroke="none" /></>,
  drag: <><circle cx="9" cy="7" r="1" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="9" cy="17" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="7" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="17" r="1" fill="currentColor" stroke="none" /></>,
  history: <><path d="M4 4v6h6" /><path d="M4 10a8 8 0 118 10" /><path d="M12 8v4l3 2" /></>,
  commandKey: <><path d="M9 15a3 3 0 11-3-3h12a3 3 0 11-3 3V9a3 3 0 113-3H6a3 3 0 113 3z" /></>,
  returnKey: <><path d="M9 10h9v4" /><path d="M9 10l3-3M9 10l3 3" /></>,
  arrowRight: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
  arrowLeft: <><path d="M19 12H5M11 6l-6 6 6 6" /></>,
  split: <><path d="M6 4v4l6 4 6-4V4" /><path d="M12 12v8" /></>,
  user: <><circle cx="12" cy="8" r="3.4" /><path d="M5 20c1-4 4-6 7-6s6 2 7 6" /></>,
  attach: <><path d="M20 11l-8 8a5 5 0 01-7-7l8-8a3.5 3.5 0 015 5l-8 8a2 2 0 01-3-3l7-7" /></>,
  phone: <><path d="M5 4h4l2 5-2 1a11 11 0 005 5l1-2 5 2v4a2 2 0 01-2 2A17 17 0 013 6a2 2 0 012-2z" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><circle cx="12" cy="8" r=".8" fill="currentColor" stroke="none" /></>,
};

export function Icon({ name, size = 16, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ flexShrink: 0, ...style }}
      aria-hidden
    >
      {PATHS[name]}
    </svg>
  );
}
