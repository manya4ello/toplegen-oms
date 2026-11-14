import type { Metadata } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans, Inter, Noto_Sans_Hebrew, Open_Sans, Roboto, Rubik } from 'next/font/google';
import { cookies, headers } from 'next/headers';
import { Providers } from '@/components/providers';
import { isLocale, isTheme, getDir, DEFAULT_LOCALE, DEFAULT_THEME } from '@/lib/i18n';
import type { Locale, Theme } from '@/lib/i18n';
import './globals.css';

const plexSans = IBM_Plex_Sans({
  variable: '--font-plex-sans',
  subsets: ['latin', 'cyrillic'],
  weight: ['400', '500', '600', '700'],
});

const plexMono = IBM_Plex_Mono({
  variable: '--font-plex-mono',
  subsets: ['latin'],
  weight: ['400', '500'],
});

// Document branding preview fonts
const inter = Inter({
  variable: '--font-inter',
  subsets: ['latin', 'cyrillic'],
  weight: ['400', '500', '600', '700'],
});

const roboto = Roboto({
  variable: '--font-roboto',
  subsets: ['latin', 'cyrillic'],
  weight: ['400', '500', '700'],
});

const openSans = Open_Sans({
  variable: '--font-open-sans',
  subsets: ['latin', 'cyrillic', 'hebrew'],
  weight: ['400', '600', '700'],
});

// Rubik — Latin + Cyrillic + Hebrew (designed in Israel)
const rubik = Rubik({
  variable: '--font-rubik',
  subsets: ['latin', 'cyrillic', 'hebrew'],
  weight: ['400', '500', '700'],
});

// Hebrew font — loaded globally, activated via lang="he" on <html>
const notoHebrew = Noto_Sans_Hebrew({
  variable: '--font-hebrew',
  subsets: ['hebrew'],
  weight: ['400', '500', '600', '700'],
});

export const metadata: Metadata = {
  title: 'Toplegen',
  description: 'B2B Trade Operations Platform',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();

  const rawTheme = cookieStore.get('theme')?.value;
  const rawLocale = cookieStore.get('locale')?.value;

  const theme: Theme = isTheme(rawTheme) ? rawTheme : DEFAULT_THEME;

  // Locale priority: 1) cookie  2) Accept-Language header  3) default
  let locale: Locale;
  if (isLocale(rawLocale)) {
    locale = rawLocale;
  } else {
    const headerStore = await headers();
    const acceptLang = headerStore.get('accept-language') ?? '';
    const browserLang = acceptLang.split(',').map((s) => s.split(';')[0]!.trim().slice(0, 2).toLowerCase());
    const detected = browserLang.find((l): l is Locale => isLocale(l));
    locale = detected ?? DEFAULT_LOCALE;
  }

  const isDark = theme === 'dark' || theme === 'dusk';
  const dir = getDir(locale);

  return (
    <html
      lang={locale}
      dir={dir}
      data-theme={theme}
      className={`${plexSans.variable} ${plexMono.variable} ${notoHebrew.variable} ${inter.variable} ${roboto.variable} ${openSans.variable} ${rubik.variable} h-full antialiased${isDark ? ' dark' : ''}`}
    >
      <body className="min-h-full flex flex-col">
        <Providers initialTheme={theme} initialLocale={locale}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
