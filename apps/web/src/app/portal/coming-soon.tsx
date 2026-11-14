import { EmptyState, type ArtKey } from '@/components/empty-state';

interface ComingSoonProps {
  title: string;
  body?: string;
  art?: ArtKey;
}

/**
 * Placeholder for portal routes that exist in the sidebar nav (FEAT-102 shell)
 * but whose UI ships in later phases. Renders a centered EmptyState with
 * "Coming soon" copy so the route is reachable but visibly unfinished.
 */
export function ComingSoon({ title, body, art = 'doc' }: ComingSoonProps) {
  return (
    <div style={{ padding: '40px 28px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ maxWidth: 520, width: '100%' }}>
        <EmptyState
          art={art}
          title={title}
          body={body ?? 'This page is part of the new customer portal redesign and will land in a later phase.'}
        />
      </div>
    </div>
  );
}
