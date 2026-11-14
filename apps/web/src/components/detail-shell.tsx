/**
 * Detail-view shell primitives — design brief §3.2.
 *
 * Three composable building blocks for entity detail pages:
 *   <DetailViewShell> — outer 2-column layout (main 65-70% / right rail 30-35%)
 *                       with optional header + path stepper above
 *   <RightRailSection> — sticky aside section card with consistent spacing
 *   <PropertiesPanel>  — read-only key/value list with a section title
 *
 * v1: read-only (no inline edit). Inline edit per cell type ships as a
 * separate FEAT once the per-type editor catalogue is sketched out
 * (text / select / date / money / mention).
 *
 * Pages opt-in incrementally — they can adopt just <PropertiesPanel> in
 * an existing aside, or wrap the whole page in <DetailViewShell>.
 */

import type { CSSProperties, ReactNode } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
//                            DetailViewShell
// ─────────────────────────────────────────────────────────────────────────────

interface DetailViewShellProps {
  /** Header zone — typically eyebrow + title + status pill + actions. */
  header?: ReactNode;
  /** Optional path stepper / document chain shown between header and body. */
  meta?: ReactNode;
  /** Right rail (sticky). Composed of <RightRailSection> children. */
  rightRail?: ReactNode;
  /** Width override. Default `max-w-[1400px]`. */
  maxWidthClass?: string;
  children: ReactNode;
}

export function DetailViewShell({
  header,
  meta,
  rightRail,
  maxWidthClass = 'max-w-[1400px]',
  children,
}: DetailViewShellProps) {
  return (
    <main
      className="min-h-screen px-6 py-6"
      style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}
    >
      <section className={`mx-auto flex flex-col gap-5 ${maxWidthClass}`}>
        {header}
        {meta}
        <div
          className={`grid gap-5 ${rightRail ? 'lg:grid-cols-[1fr_320px]' : ''}`}
        >
          <div className="min-w-0 flex flex-col gap-5">{children}</div>
          {rightRail && (
            <aside
              className="hidden lg:flex lg:flex-col lg:gap-3 self-start sticky"
              style={{ top: 16 }}
            >
              {rightRail}
            </aside>
          )}
        </div>
        {rightRail && (
          <aside className="flex flex-col gap-3 lg:hidden">{rightRail}</aside>
        )}
      </section>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                          RightRailSection
// ─────────────────────────────────────────────────────────────────────────────

interface RightRailSectionProps {
  /** Optional eyebrow header text. Rendered uppercase + tracking. */
  title?: string;
  /** Right-side tools (e.g. "Edit", "+", "View all"). */
  toolbar?: ReactNode;
  /** Custom padding class for the body. Default `p-3`. */
  bodyClassName?: string;
  /** Override container background — e.g. tone-tinted info card. */
  style?: CSSProperties;
  children: ReactNode;
}

export function RightRailSection({
  title,
  toolbar,
  bodyClassName = 'p-3',
  style,
  children,
}: RightRailSectionProps) {
  return (
    <section
      className="overflow-hidden rounded-lg"
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        ...style,
      }}
    >
      {(title || toolbar) && (
        <header
          className="flex h-9 items-center justify-between px-3"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          {title && (
            <h3
              className="font-mono text-[10.5px] uppercase tracking-[0.18em]"
              style={{ color: 'var(--text-3)' }}
            >
              {title}
            </h3>
          )}
          {toolbar}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                            PropertiesPanel
// ─────────────────────────────────────────────────────────────────────────────

export interface PropertyRow {
  /** Property name shown on the left side. */
  label: string;
  /** Either a string (rendered with default styling) or any ReactNode. */
  value: ReactNode;
  /** When true, renders mono + tabular-nums. */
  mono?: boolean;
  /** Hide the row entirely. Convenient for conditional fields. */
  hidden?: boolean;
}

interface PropertiesPanelProps {
  title?: string;
  rows: PropertyRow[];
  /** Toolbar slot, e.g. an "Edit" link to settings. */
  toolbar?: ReactNode;
}

export function PropertiesPanel({ title = 'Properties', rows, toolbar }: PropertiesPanelProps) {
  const visible = rows.filter((r) => !r.hidden);
  if (visible.length === 0) return null;
  return (
    <RightRailSection title={title} toolbar={toolbar} bodyClassName="">
      <dl className="grid grid-cols-[110px_1fr] divide-y" style={{ borderColor: 'var(--border-1)' }}>
        {visible.map((row, i) => (
          <PropertyRowItem key={`${row.label}-${i}`} row={row} />
        ))}
      </dl>
    </RightRailSection>
  );
}

function PropertyRowItem({ row }: { row: PropertyRow }) {
  return (
    <>
      <dt
        className="px-3 py-2 text-[11.5px]"
        style={{ color: 'var(--text-3)', borderTop: '1px solid var(--border-1)' }}
      >
        {row.label}
      </dt>
      <dd
        className={`px-3 py-2 text-[12.5px] truncate ${row.mono ? 'mono' : ''}`}
        style={{ color: 'var(--text-1)', borderTop: '1px solid var(--border-1)' }}
      >
        {row.value}
      </dd>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                           DetailViewHeader
// ─────────────────────────────────────────────────────────────────────────────

interface DetailViewHeaderProps {
  eyebrow?: string;
  /** Entity number / title (rendered mono + bold). */
  title: ReactNode;
  /** Smaller subtitle below title. */
  subtitle?: ReactNode;
  /** Actions (top-right): primary CTA + secondary buttons. */
  actions?: ReactNode;
  /** Status pill, rendered to the right of the title. */
  status?: ReactNode;
}

export function DetailViewHeader({
  eyebrow,
  title,
  subtitle,
  actions,
  status,
}: DetailViewHeaderProps) {
  return (
    <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        {eyebrow && (
          <p
            className="font-mono text-[10px] uppercase tracking-[0.22em]"
            style={{ color: 'var(--text-3)' }}
          >
            {eyebrow}
          </p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
            {title}
          </h1>
          {status}
        </div>
        {subtitle && (
          <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
