// Internal portal scope wrapper — applies graphite accent + dark chrome palette
// to the /internal/** subtree, plus surfaces an env-strip CSS variable so the
// top-bar can render a non-prod warning band without prop-drilling.
//
// The accent / chrome / env-strip CSS vars live in globals.css under
// `.internal-scope`. This component only wires up the inline `--env-strip`
// override per environment.

import type { ReactNode } from 'react';

export type AppEnv = 'prod' | 'staging' | 'dev';

const ENV_STRIP_COLOR: Record<AppEnv, string> = {
  prod: 'transparent',
  staging: '#f59e0b',
  dev: '#8b5cf6',
};

export function resolveAppEnv(): AppEnv {
  const raw = (process.env.APP_ENV ?? '').toLowerCase();
  if (raw === 'staging' || raw === 'dev') return raw;
  return 'prod';
}

interface InternalScopeProps {
  env: AppEnv;
  children: ReactNode;
}

export function InternalScope({ env, children }: InternalScopeProps) {
  return (
    <div
      className="internal-scope flex h-screen flex-col overflow-hidden"
      style={{ ['--env-strip' as string]: ENV_STRIP_COLOR[env] }}
    >
      {children}
    </div>
  );
}
