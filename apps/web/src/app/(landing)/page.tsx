import { cookies, headers } from 'next/headers';
import LandingPageClient from './landing-page-client';
import { LANDING_LANGS, type LandingLang } from './landing-i18n';

const LANDING_LANG_KEYS = Object.keys(LANDING_LANGS) as LandingLang[];

function isLandingLang(value: unknown): value is LandingLang {
  return typeof value === 'string' && (LANDING_LANG_KEYS as string[]).includes(value);
}

/**
 * Pick the best landing language from an Accept-Language header. Honours
 * quality factors so e.g. `ru,en;q=0.9,he;q=0.7` resolves to ru.
 *
 * Falls back to 'en' when nothing supported is offered — landing-specific
 * default differs from the app default ('ru') because the marketing site
 * is reachable from anywhere and English is the safest unknown-visitor pick.
 */
function pickLangFromAcceptLanguage(header: string): LandingLang | null {
  const parts = header
    .split(',')
    .map((entry) => {
      const [tag, ...rest] = entry.trim().split(';');
      const qPart = rest.find((p) => p.trim().startsWith('q='));
      const q = qPart ? Number.parseFloat(qPart.trim().slice(2)) : 1;
      return { tag: tag?.trim().slice(0, 2).toLowerCase() ?? '', q: Number.isFinite(q) ? q : 0 };
    })
    .filter((p) => p.tag.length === 2)
    .sort((a, b) => b.q - a.q);

  for (const { tag } of parts) {
    if (isLandingLang(tag)) return tag;
  }
  return null;
}

async function resolveInitialLang(): Promise<LandingLang> {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get('locale')?.value;
  if (isLandingLang(cookieLocale)) return cookieLocale;

  const headerStore = await headers();
  const acceptLang = headerStore.get('accept-language') ?? '';
  const fromHeader = pickLangFromAcceptLanguage(acceptLang);
  if (fromHeader) return fromHeader;

  return 'en';
}

export default async function LandingPage() {
  const initialLang = await resolveInitialLang();
  return <LandingPageClient initialLang={initialLang} />;
}
