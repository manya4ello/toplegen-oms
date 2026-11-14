'use client';

import { useLocale, useTheme } from '@/components/providers';
import type { Theme } from '@/lib/i18n';
import { THEMES } from '@/lib/i18n';

const SWATCHES: Record<Theme, { gradient: string; ring: string }> = {
  light: {
    gradient: 'linear-gradient(135deg, #e2e8f0 0%, #fff7ed 50%, #ecfeff 100%)',
    ring: 'ring-slate-400',
  },
  dark: {
    gradient: 'linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #020617 100%)',
    ring: 'ring-slate-500',
  },
  dusk: {
    gradient: 'linear-gradient(135deg, #0f0c29 0%, #302b63 50%, #4c1d95 100%)',
    ring: 'ring-violet-400',
  },
};

export function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();
  const { t } = useLocale();

  return (
    <div className="flex items-center gap-1.5" role="radiogroup" aria-label={t.theme.label}>
      {THEMES.map((id) => {
        const { gradient, ring } = SWATCHES[id];
        const active = theme === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={t.theme[id]}
            title={t.theme[id]}
            onClick={() => setTheme(id)}
            style={{ background: gradient }}
            className={[
              'h-6 w-6 rounded-full transition-all duration-200',
              active
                ? `scale-110 ring-2 ring-offset-1 ring-offset-transparent ${ring}`
                : 'opacity-55 hover:opacity-85 hover:scale-105',
            ].join(' ')}
          />
        );
      })}
    </div>
  );
}
