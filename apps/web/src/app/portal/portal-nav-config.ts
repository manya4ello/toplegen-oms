import type { IconName } from '@/components/icon';
import type { Locale } from '@/lib/i18n';

export interface PortalNavItem {
  id: string;
  href: string;
  icon: IconName;
  label: Record<Locale, string>;
  /** Show only when portalUserTenant.canPlaceOrders is true. */
  requireCanPlaceOrders?: boolean;
}

export interface PortalNavGroup {
  /** Group title; null = first untitled group of primary work items. */
  title: Record<Locale, string> | null;
  items: PortalNavItem[];
}

export const PORTAL_NAV: PortalNavGroup[] = [
  {
    title: null,
    items: [
      {
        id: 'home',
        href: '/portal',
        icon: 'home',
        label: { en: 'Overview', ru: 'Обзор', he: 'סקירה' },
      },
      {
        id: 'rfqs',
        href: '/portal/rfqs',
        icon: 'doc',
        label: { en: 'My RFQs', ru: 'Мои запросы', he: 'הבקשות שלי' },
        requireCanPlaceOrders: true,
      },
      {
        id: 'quotes',
        href: '/portal/quotations',
        icon: 'docs',
        label: { en: 'Quotations', ru: 'Предложения', he: 'הצעות' },
      },
      {
        id: 'orders',
        href: '/portal/orders',
        icon: 'invoice',
        label: { en: 'Orders', ru: 'Заказы', he: 'הזמנות' },
      },
      {
        id: 'ship',
        href: '/portal/shipments',
        icon: 'cube',
        label: { en: 'Shipments', ru: 'Отгрузки', he: 'משלוחים' },
      },
      {
        id: 'trials',
        href: '/portal/trials',
        icon: 'box',
        label: { en: 'Trials', ru: 'Испытания', he: 'ניסיונות' },
      },
    ],
  },
  {
    title: { en: 'Catalog', ru: 'Каталог', he: 'קטלוג' },
    items: [
      {
        id: 'browse',
        href: '/portal/catalog',
        icon: 'catalog',
        label: { en: 'Browse products', ru: 'Каталог', he: 'מוצרים' },
      },
      {
        id: 'lists',
        href: '/portal/saved-lists',
        icon: 'star',
        label: { en: 'Saved lists', ru: 'Списки', he: 'רשימות' },
      },
    ],
  },
  {
    title: { en: 'Finance', ru: 'Финансы', he: 'כספים' },
    items: [
      {
        id: 'balance',
        href: '/portal/balance',
        icon: 'money',
        label: { en: 'Balance', ru: 'Баланс', he: 'יתרה' },
      },
      {
        id: 'docs',
        href: '/portal/documents',
        icon: 'doc',
        label: { en: 'Documents', ru: 'Документы', he: 'מסמכים' },
      },
    ],
  },
  {
    title: { en: 'Account', ru: 'Аккаунт', he: 'חשבון' },
    items: [
      {
        id: 'profile',
        href: '/portal/profile',
        icon: 'company',
        label: { en: 'Company profile', ru: 'Профиль', he: 'פרופיל' },
      },
      {
        id: 'team',
        href: '/portal/team',
        icon: 'contact',
        label: { en: 'Team & contacts', ru: 'Команда', he: 'צוות' },
      },
      {
        id: 'settings',
        href: '/portal/settings',
        icon: 'settings',
        label: { en: 'Settings', ru: 'Настройки', he: 'הגדרות' },
      },
    ],
  },
];
