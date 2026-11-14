import { cookies } from 'next/headers';
import { dict, isLocale, DEFAULT_LOCALE } from './i18n';

export async function getServerLocale() {
  const cookieStore = await cookies();
  const raw = cookieStore.get('locale')?.value;
  const locale = isLocale(raw) ? raw : DEFAULT_LOCALE;
  return { locale, t: dict[locale] };
}
