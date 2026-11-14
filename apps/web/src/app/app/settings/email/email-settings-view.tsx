'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { emailSettingsCopy, type EmailSettingsCopy } from './email-settings-copy';
import type {
  EmailConnectorView,
  EmailGrantView,
  EmailOwnership,
  ManagedUserOption,
  RoleOption,
} from './email-settings.types';

type EmailScope = 'personal' | 'organization' | 'all';
type ReturnContext =
  | 'personal-settings'
  | 'organization-setup'
  | 'organization-settings';

interface EmailSettingsViewProps {
  scope?: EmailScope;
  returnContext?: ReturnContext;
  embedded?: boolean;
  onReadyChange?: (ready: boolean) => void;
}

interface ActorView {
  permissions: string[];
}

interface ProviderAvailability {
  provider: 'google' | 'microsoft';
  personal: boolean;
  organization: boolean;
  unavailableReason: 'operator_configuration_required';
}

interface PendingAuthorization {
  id: string;
  provider: 'GOOGLE' | 'MICROSOFT';
  ownership: EmailOwnership;
  status: 'PENDING' | 'EXCHANGING';
  expiresAt: string;
}

const inputClass =
  'min-h-11 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 outline-none transition focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-60';
const primaryButton =
  'inline-flex min-h-11 items-center justify-center rounded-input bg-accent px-4 text-sm font-semibold text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-55';
const secondaryButton =
  'inline-flex min-h-11 items-center justify-center rounded-input border border-border-1 bg-surface px-4 text-sm font-semibold text-text-2 transition hover:border-text-2 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-55';

export function EmailSettingsView({
  scope = 'all',
  returnContext,
  embedded = false,
  onReadyChange,
}: EmailSettingsViewProps) {
  const { locale } = useLocale();
  const t = emailSettingsCopy(locale);
  const [actor, setActor] = useState<ActorView | null>(null);
  const [connectors, setConnectors] = useState<EmailConnectorView[]>([]);
  const [availability, setAvailability] = useState<ProviderAvailability[]>([]);
  const [pending, setPending] = useState<PendingAuthorization[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [oauthResult, setOauthResult] = useState<string | null>(null);
  const [oauthProvider, setOauthProvider] = useState<'google' | 'microsoft' | null>(null);
  const [mutationStatus, setMutationStatus] = useState<string | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const mutationStatusRef = useRef<HTMLDivElement>(null);

  const reload = async () => {
    setError(null);
    try {
      const [me, registry, providers, authorizations] = await Promise.all([
        apiJson<{ user: ActorView }>('/api/proxy/auth/me'),
        apiJson<EmailConnectorView[]>('/api/proxy/email/connectors'),
        apiJson<{ items: ProviderAvailability[] }>('/api/proxy/email/oauth/providers'),
        apiJson<{ items: PendingAuthorization[] }>(
          '/api/proxy/email/oauth/authorizations',
        ),
      ]);
      setActor(me.user);
      setConnectors(registry);
      setAvailability(providers.items);
      setPending(authorizations.items);
    } catch {
      setError(t.loadError);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setOauthResult(params.get('emailOAuth'));
    const provider = params.get('provider');
    setOauthProvider(provider === 'google' || provider === 'microsoft' ? provider : null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!loading && oauthResult) resultRef.current?.focus();
  }, [loading, oauthResult]);

  const reloadAfterMutation = async () => {
    await reload();
    setMutationStatus(t.updated);
    window.requestAnimationFrame(() => mutationStatusRef.current?.focus());
  };

  const permissions = new Set(actor?.permissions ?? []);
  const canPersonal = permissions.has('email.connections.personal.manage');
  const canOrganization = permissions.has(
    'email.connections.organization.manage',
  );
  const visiblePersonal = scope !== 'organization' && canPersonal;
  const visibleOrganization = scope !== 'personal' && canOrganization;
  const activeOrganization = connectors.some(
    (item) =>
      item.ownership === 'ORGANIZATION' && isConnectorReady(item),
  );

  useEffect(() => {
    onReadyChange?.(activeOrganization);
  }, [activeOrganization, onReadyChange]);

  if (loading) {
    return (
      <div className="card-surface rounded-lg border p-4" role="status">
        <p className="text-sm text-text-3">{t.loading}</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <div aria-live="polite">
        {oauthResult ? (
          <div
            ref={resultRef}
            tabIndex={-1}
            role={oauthResult === 'connected' ? 'status' : 'alert'}
            data-testid="email-oauth-result"
            className={`rounded-lg border px-4 py-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              oauthResult === 'connected'
                ? 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg'
                : 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg'
            }`}
          >
            {oauthProvider ? `${oauthProviderLabel(oauthProvider, t)}: ` : null}
            {oauthMessage(oauthResult, t)}
          </div>
        ) : null}
      </div>

      {mutationStatus ? (
        <div
          ref={mutationStatusRef}
          tabIndex={-1}
          role="status"
          className="rounded-card border border-tone-success-bd bg-tone-success-bg px-4 py-3 text-sm text-tone-success-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {mutationStatus}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-card border border-tone-critical-bd bg-tone-critical-bg px-4 py-3 text-sm text-tone-critical-fg">
          {error}
        </div>
      ) : null}

      {!visiblePersonal && !visibleOrganization ? (
        <div className="card-surface rounded-lg border p-4">
          <p className="text-sm text-text-3">{t.noPermission}</p>
        </div>
      ) : null}

      {visiblePersonal ? (
        <MailboxSection
          ownership="PERSONAL"
          title={t.personalTitle}
          description={t.personalDescription}
          connectors={connectors.filter((item) => item.ownership === 'PERSONAL')}
          availability={availability}
          pending={pending.filter((item) => item.ownership === 'PERSONAL')}
          returnContext={returnContext ?? 'personal-settings'}
          t={t}
          onChanged={reloadAfterMutation}
          retryProvider={oauthResult && oauthResult !== 'connected' ? oauthProvider : null}
        />
      ) : null}

      {visibleOrganization ? (
        <MailboxSection
          ownership="ORGANIZATION"
          title={t.organizationTitle}
          description={t.organizationDescription}
          connectors={connectors.filter(
            (item) => item.ownership === 'ORGANIZATION',
          )}
          availability={availability}
          pending={pending.filter((item) => item.ownership === 'ORGANIZATION')}
          returnContext={
            returnContext === 'organization-setup'
              ? 'organization-setup'
              : 'organization-settings'
          }
          t={t}
          onChanged={reloadAfterMutation}
          retryProvider={oauthResult && oauthResult !== 'connected' ? oauthProvider : null}
        />
      ) : null}

      {!embedded && scope === 'all' ? (
        <p className="text-xs text-text-3">{t.historyPreserved}</p>
      ) : null}
    </div>
  );
}

function MailboxSection({
  ownership,
  title,
  description,
  connectors,
  availability,
  pending,
  returnContext,
  t,
  onChanged,
  retryProvider,
}: {
  ownership: EmailOwnership;
  title: string;
  description: string;
  connectors: EmailConnectorView[];
  availability: ProviderAvailability[];
  pending: PendingAuthorization[];
  returnContext: ReturnContext;
  t: EmailSettingsCopy;
  onChanged: () => Promise<void>;
  retryProvider: 'google' | 'microsoft' | null;
}) {
  const [microsoftMailbox, setMicrosoftMailbox] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const active = connectors.filter((item) => item.lifecycle !== 'DISCONNECTED');
  const canAddMicrosoft =
    ownership === 'PERSONAL' || isEmail(microsoftMailbox.trim());

  return (
    <section
      className="card-surface rounded-lg border p-4 sm:p-5"
      aria-labelledby={`email-${ownership.toLowerCase()}-heading`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2
            id={`email-${ownership.toLowerCase()}-heading`}
            className="text-lg font-semibold text-text-1"
          >
            {title}
          </h2>
          <p className="mt-1 text-sm text-text-3">{description}</p>
        </div>
        <StatusBadge ready={active.some(isOperational)} t={t} />
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <ProviderCard
          provider="google"
          title={t.google}
          ownership={ownership}
          returnContext={returnContext}
          connectors={connectors.filter((item) => item.provider === 'GOOGLE')}
          opening={opening === 'google'}
          onOpening={() => setOpening('google')}
          t={t}
          available={
            availability.find((item) => item.provider === 'google')?.[
              ownership === 'PERSONAL' ? 'personal' : 'organization'
            ] ?? false
          }
          pendingAuthorization={pending.find((item) => item.provider === 'GOOGLE')}
          onChanged={onChanged}
          retry={retryProvider === 'google'}
        />
        <ProviderCard
          provider="microsoft"
          title={t.microsoft}
          ownership={ownership}
          returnContext={returnContext}
          connectors={connectors.filter(
            (item) => item.provider === 'MICROSOFT',
          )}
          opening={opening === 'microsoft'}
          onOpening={() => setOpening('microsoft')}
          targetMailbox={
            ownership === 'ORGANIZATION' ? microsoftMailbox.trim() : undefined
          }
          connectDisabled={!canAddMicrosoft}
          t={t}
          available={
            availability.find((item) => item.provider === 'microsoft')?.[
              ownership === 'PERSONAL' ? 'personal' : 'organization'
            ] ?? false
          }
          pendingAuthorization={pending.find(
            (item) => item.provider === 'MICROSOFT',
          )}
          onChanged={onChanged}
          retry={retryProvider === 'microsoft'}
        >
          {ownership === 'ORGANIZATION' ? (
            <label className="mt-3 block text-sm text-text-2">
              <span className="font-medium">{t.microsoftMailbox}</span>
              <input
                type="email"
                value={microsoftMailbox}
                onChange={(event) => setMicrosoftMailbox(event.target.value)}
                aria-describedby="microsoft-mailbox-hint"
                className={`${inputClass} mt-1.5`}
                placeholder="sales@example.com"
              />
              <span id="microsoft-mailbox-hint" className="mt-1 block text-xs text-text-3">
                {t.microsoftMailboxHint}
              </span>
            </label>
          ) : null}
        </ProviderCard>
      </div>

      {connectors.map((connector) => (
        <ConnectorSummary
          key={connector.id}
          connector={connector}
          returnContext={returnContext}
          t={t}
          onChanged={onChanged}
        />
      ))}

      <OtherMailServer
        ownership={ownership}
        connector={connectors.find((item) => item.provider === 'SMTP_IMAP')}
        t={t}
        onChanged={onChanged}
      />
    </section>
  );
}

function ProviderCard({
  provider,
  title,
  ownership,
  returnContext,
  connectors,
  opening,
  onOpening,
  targetMailbox,
  connectDisabled,
  t,
  available,
  pendingAuthorization,
  onChanged,
  retry,
  children,
}: {
  provider: 'google' | 'microsoft';
  title: string;
  ownership: EmailOwnership;
  returnContext: ReturnContext;
  connectors: EmailConnectorView[];
  opening: boolean;
  onOpening: () => void;
  targetMailbox?: string;
  connectDisabled?: boolean;
  t: EmailSettingsCopy;
  available: boolean;
  pendingAuthorization?: PendingAuthorization;
  onChanged: () => Promise<void>;
  retry: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border-1 bg-surface-2/45 p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-text-1">{title}</h3>
        <span className="rounded-tag bg-accent-tint px-2 py-1 text-xs font-medium text-accent">
          {t.recommended}
        </span>
      </div>
      {children}
      {!available ? (
        <p className="mt-3 rounded-card border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-sm text-tone-attention-fg" role="status">
          {t.operatorPrerequisite}
        </p>
      ) : pendingAuthorization ? (
        <PendingAuthorizationNotice
          authorization={pendingAuthorization}
          t={t}
          onChanged={onChanged}
        />
      ) : (
        <OAuthForm
          provider={provider}
          providerLabel={title}
          ownership={ownership}
          returnContext={returnContext}
          targetMailbox={targetMailbox}
          opening={opening}
          disabled={connectDisabled}
          onOpening={onOpening}
          label={retry ? t.retry : connectors.length > 0 ? t.connectAnother : t.connect}
          t={t}
        />
      )}
    </div>
  );
}

function PendingAuthorizationNotice({
  authorization,
  t,
  onChanged,
}: {
  authorization: PendingAuthorization;
  t: EmailSettingsCopy;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiJson(`/api/email/oauth/authorizations/${authorization.id}`, {
        method: 'DELETE',
        headers: mutationHeaders(),
      });
      await onChanged();
    } catch (cause) {
      setError(errorMessage(cause, t.loadError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 rounded-card border border-tone-info-bd bg-tone-info-bg p-3 text-sm text-tone-info-fg" role="status">
      <p className="font-medium">{t.pending}</p>
      <p className="mt-1 text-xs">{t.pendingHelp}</p>
      <button type="button" className={`${secondaryButton} mt-3`} disabled={busy} onClick={() => void cancel()}>
        {t.cancelAuthorization}
      </button>
      {error ? <p role="alert" className="mt-2 text-xs text-tone-critical-fg">{error}</p> : null}
    </div>
  );
}

function OAuthForm({
  provider,
  providerLabel,
  ownership,
  returnContext,
  targetConnectorId,
  targetMailbox,
  opening,
  disabled,
  onOpening,
  label,
  t,
}: {
  provider: 'google' | 'microsoft';
  providerLabel: string;
  ownership: EmailOwnership;
  returnContext: ReturnContext;
  targetConnectorId?: string;
  targetMailbox?: string;
  opening: boolean;
  disabled?: boolean;
  onOpening: () => void;
  label: string;
  t: EmailSettingsCopy;
}) {
  return (
    <form
      method="post"
      action="/api/email/oauth/initiate"
      className="mt-4"
      onSubmit={onOpening}
    >
      <input type="hidden" name="provider" value={provider} />
      <input
        type="hidden"
        name="ownership"
        value={ownership === 'PERSONAL' ? 'personal' : 'organization'}
      />
      <input type="hidden" name="capability" value="read_send" />
      <input type="hidden" name="returnContext" value={returnContext} />
      {targetConnectorId ? (
        <input type="hidden" name="targetConnectorId" value={targetConnectorId} />
      ) : null}
      {targetMailbox ? (
        <input type="hidden" name="targetMailbox" value={targetMailbox} />
      ) : null}
      <button
        type="submit"
        aria-label={`${opening ? t.opening : label} ${providerLabel}`}
        disabled={opening || disabled}
        className={primaryButton}
      >
        {opening ? t.opening : label}
      </button>
    </form>
  );
}

function ConnectorSummary({
  connector,
  returnContext,
  t,
  onChanged,
}: {
  connector: EmailConnectorView;
  returnContext: ReturnContext;
  t: EmailSettingsCopy;
  onChanged: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [historyConfirming, setHistoryConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const provider = connector.provider === 'GOOGLE' ? 'google' : 'microsoft';
  const needsProviderAck = connector.lifecycle === 'MANUAL_ACTION_REQUIRED';
  const disconnectInProgress =
    connector.lifecycle === 'LOCALLY_DISABLED' ||
    connector.lifecycle === 'REVOCATION_PENDING';
  const canOAuth = connector.provider !== 'SMTP_IMAP';
  const canRequestHistory =
    connector.effectiveCapabilities?.manage === true &&
    connector.readHealth !== 'BLOCKED' &&
    ['NOT_REQUESTED', 'FAILED'].includes(connector.historySyncState);

  const disconnect = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiJson(`/api/email/connectors/${connector.id}`, {
        method: 'DELETE',
        headers: mutationHeaders(),
      });
      setConfirming(false);
      await onChanged();
    } catch (cause) {
      setMessage(errorMessage(cause, t.loadError));
    } finally {
      setBusy(false);
    }
  };

  const acknowledge = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiJson(`/api/email/connectors/${connector.id}/revocation-ack`, {
        method: 'POST',
        headers: mutationHeaders(),
        body: '{}',
      });
      await onChanged();
    } catch (cause) {
      setMessage(errorMessage(cause, t.loadError));
    } finally {
      setBusy(false);
    }
  };

  const requestHistory = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await apiJson(`/api/email/connectors/${connector.id}/history`, {
        method: 'POST',
        headers: mutationHeaders(),
        body: '{}',
      });
      setHistoryConfirming(false);
      await onChanged();
    } catch (cause) {
      setMessage(errorMessage(cause, t.loadError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="mt-4 rounded-lg border border-border-1 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-medium text-text-1">{connector.canonicalEmail}</p>
          <p className="mt-1 text-xs text-text-3">
            {providerLabel(connector.provider, t)} · {lifecycleLabel(connector.lifecycle, t)}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Health label={t.read} health={connector.readHealth} t={t} />
          <Health label={t.send} health={connector.sendHealth} t={t} />
        </div>
      </div>

      {needsProviderAck ? (
        <div className="mt-3 rounded-card border border-tone-attention-bd bg-tone-attention-bg p-3 text-sm text-tone-attention-fg" role="alert">
          <p>{t.disconnectedLocally}</p>
          <p className="mt-1 text-xs text-text-3">
            {connector.provider === 'GOOGLE'
              ? t.providerGoogleHelp
              : t.providerMicrosoftHelp}
          </p>
          <button type="button" onClick={() => void acknowledge()} disabled={busy} className={`${secondaryButton} mt-3`}>
            {t.revokedAtProvider}
          </button>
        </div>
      ) : null}

      {disconnectInProgress ? (
        <div className="mt-3 rounded-card border border-tone-info-bd bg-tone-info-bg p-3 text-sm text-tone-info-fg" role="status">
          <p className="font-medium">
            {connector.lifecycle === 'REVOCATION_PENDING'
              ? t.disconnecting
              : t.disconnected}
          </p>
          <p className="mt-1 text-xs">{t.disconnectHelp}</p>
        </div>
      ) : null}

      {message ? <p role="alert" className="mt-2 text-sm text-tone-critical-fg">{message}</p> : null}

      <div className="mt-3 rounded-card border border-border-1 bg-surface-2 p-3">
        <p className="text-sm font-medium text-text-1">
          {formatTemplate(t.newMailBoundary, {
            date: formatMailboxDate(connector.inboundCutoffAt),
          })}
        </p>
        <p className="mt-1 text-xs text-text-3">{t.oldMailProtected}</p>
        {connector.historySyncState === 'QUEUED' ? (
          <p className="mt-2 text-sm text-tone-info-fg" role="status">{t.historyQueued}</p>
        ) : null}
        {connector.historySyncState === 'RUNNING' ? (
          <p className="mt-2 text-sm text-tone-info-fg" role="status">{t.historyRunning}</p>
        ) : null}
        {connector.historySyncState === 'COMPLETED' ? (
          <p className="mt-2 text-sm text-tone-success-fg" role="status">
            {formatTemplate(t.historyCompleted, {
              count: String(connector.historyProcessedCount),
            })}
          </p>
        ) : null}
        {connector.historySyncState === 'FAILED' ? (
          <p className="mt-2 text-sm text-tone-critical-fg" role="alert">{t.historyFailed}</p>
        ) : null}
        {canRequestHistory ? (
          historyConfirming ? (
            <div className="mt-3 border-t border-border-1 pt-3">
              <p className="text-sm font-medium text-text-1">{t.processHistoryConfirm}</p>
              <p className="mt-1 text-xs text-text-3">{t.processHistoryCost}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => void requestHistory()} disabled={busy} className={primaryButton}>
                  {busy ? t.historyStarting : t.confirmHistory}
                </button>
                <button type="button" onClick={() => setHistoryConfirming(false)} disabled={busy} className={secondaryButton}>
                  {t.cancel}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setHistoryConfirming(true)} className={`${secondaryButton} mt-3`}>
              {t.processHistory}
            </button>
          )
        ) : null}
      </div>

      {!needsProviderAck && !disconnectInProgress ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {canOAuth &&
          ['REAUTH_REQUIRED', 'DEGRADED', 'DISCONNECTED'].includes(
            connector.lifecycle,
          ) ? (
            <OAuthForm
              provider={provider}
              providerLabel={providerLabel(connector.provider, t)}
              ownership={connector.ownership}
              returnContext={returnContext}
              targetConnectorId={connector.id}
              targetMailbox={
                connector.provider === 'MICROSOFT' &&
                connector.ownership === 'ORGANIZATION'
                  ? connector.canonicalEmail
                  : undefined
              }
              opening={busy}
              onOpening={() => setBusy(true)}
              label={t.reconnect}
              t={t}
            />
          ) : null}
          {connector.lifecycle !== 'DISCONNECTED' ? (
            confirming ? (
              <div className="w-full rounded-card border border-tone-critical-bd bg-tone-critical-bg p-3">
                <p className="text-sm font-medium text-text-1">{t.disconnectConfirm}</p>
                <p className="mt-1 text-xs text-text-3">{t.disconnectHelp}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void disconnect()} disabled={busy} className={primaryButton}>
                    {busy ? t.disconnecting : t.confirm}
                  </button>
                  <button type="button" onClick={() => setConfirming(false)} disabled={busy} className={secondaryButton}>
                    {t.cancel}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirming(true)} className={secondaryButton}>
                {t.disconnect}
              </button>
            )
          ) : null}
        </div>
      ) : null}

      {connector.ownership === 'ORGANIZATION' && connector.grants ? (
        <GrantMatrix connector={connector} t={t} onChanged={onChanged} />
      ) : null}
    </article>
  );
}

function formatTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '');
}

function formatMailboxDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
}

function GrantMatrix({
  connector,
  t,
  onChanged,
}: {
  connector: EmailConnectorView;
  t: EmailSettingsCopy;
  onChanged: () => Promise<void>;
}) {
  const [users, setUsers] = useState<ManagedUserOption[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [targetsUnavailable, setTargetsUnavailable] = useState(false);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      apiJson<{ items: ManagedUserOption[] }>('/api/proxy/users'),
      apiJson<{ items: RoleOption[] }>('/api/proxy/roles'),
    ])
      .then(([userResult, roleResult]) => {
        setUsers(userResult.items.filter((item) => item.isActive));
        setRoles(roleResult.items);
      })
      .catch(() => setTargetsUnavailable(true));
  }, []);

  const updateGrant = async (
    grant: EmailGrantView,
    next: Partial<Pick<EmailGrantView, 'canRead' | 'canSend' | 'canManage' | 'isActive'>>,
  ) => {
    setBusy(grant.id);
    setError(null);
    try {
      await saveGrant(connector.id, {
        subject: grant.userId
          ? { userId: grant.userId }
          : { roleCode: grant.roleCode! },
        canRead: next.canRead ?? grant.canRead,
        canSend: next.canSend ?? grant.canSend,
        canManage: next.canManage ?? grant.canManage,
        isActive: next.isActive ?? grant.isActive,
        expectedVersion: grant.version,
      });
      await onChanged();
    } catch (cause) {
      setError(errorMessage(cause, t.loadError));
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    if (!selected) return;
    setBusy('new');
    setError(null);
    const [kind, value] = selected.split(':', 2);
    try {
      await saveGrant(connector.id, {
        subject: kind === 'user' ? { userId: value } : { roleCode: value },
        canRead: true,
        canSend: false,
        canManage: false,
        isActive: true,
        expectedVersion: 0,
      });
      setSelected('');
      await onChanged();
    } catch (cause) {
      setError(errorMessage(cause, t.loadError));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-4 border-t border-border-1 pt-4">
      <h4 className="font-semibold text-text-1">{t.grants}</h4>
      <p className="mt-1 text-xs text-text-3">{t.grantDescription}</p>
      {connector.grants?.length ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[580px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border-1 text-start text-xs text-text-3">
                <th scope="col" className="px-2 py-2 text-start">{t.subject}</th>
                <th scope="col" className="px-2 py-2">{t.read}</th>
                <th scope="col" className="px-2 py-2">{t.send}</th>
                <th scope="col" className="px-2 py-2">{t.manage}</th>
                <th scope="col" className="px-2 py-2">{t.active}</th>
              </tr>
            </thead>
            <tbody>
              {connector.grants.map((grant) => (
                <GrantRow
                  key={grant.id}
                  grant={grant}
                  busy={busy === grant.id}
                  t={t}
                  onChange={updateGrant}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-3 text-sm text-text-3">{t.noGrants}</p>
      )}

      {targetsUnavailable ? (
        <p className="mt-3 text-xs text-tone-attention-fg" role="status">{t.usersUnavailable}</p>
      ) : (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <label className="grow text-sm text-text-2">
            <span className="sr-only">{t.chooseSubject}</span>
            <select value={selected} onChange={(event) => setSelected(event.target.value)} className={inputClass}>
              <option value="">{t.chooseSubject}</option>
              {users.map((user) => (
                <option key={user.id} value={`user:${user.id}`}>
                  {user.displayName} · {user.login}
                </option>
              ))}
              {roles.map((role) => (
                <option key={role.code} value={`role:${role.code}`}>
                  {role.displayName}
                </option>
              ))}
            </select>
          </label>
          <button type="button" disabled={!selected || busy !== null} onClick={() => void add()} className={secondaryButton}>
            {busy === 'new' ? t.saving : t.addGrant}
          </button>
        </div>
      )}
      {error ? <p className="mt-2 text-sm text-tone-critical-fg" role="alert">{error}</p> : null}
    </div>
  );
}

function GrantRow({
  grant,
  busy,
  t,
  onChange,
}: {
  grant: EmailGrantView;
  busy: boolean;
  t: EmailSettingsCopy;
  onChange: (grant: EmailGrantView, next: Partial<EmailGrantView>) => Promise<void>;
}) {
  const label = grant.user
    ? `${grant.user.displayName} · ${grant.user.login}`
    : grant.role?.displayName ?? grant.roleCode ?? '—';
  return (
    <tr className="border-b border-border-1/70">
      <th scope="row" className="px-2 py-2 text-start font-medium text-text-2">{label}</th>
      {(['canRead', 'canSend', 'canManage', 'isActive'] as const).map((field) => (
        <td key={field} className="p-0 text-center">
          <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              checked={grant[field]}
              disabled={busy}
              aria-label={`${label}: ${field === 'canRead' ? t.read : field === 'canSend' ? t.send : field === 'canManage' ? t.manage : t.active}`}
              onChange={(event) => void onChange(grant, { [field]: event.target.checked })}
              className="h-5 w-5 accent-accent"
            />
          </label>
        </td>
      ))}
    </tr>
  );
}

function OtherMailServer({
  ownership,
  connector,
  t,
  onChanged,
}: {
  ownership: EmailOwnership;
  connector?: EmailConnectorView;
  t: EmailSettingsCopy;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const prefix = ownership.toLowerCase();
  const validationErrorId = `${prefix}-mail-server-error`;
  const describedBy = message && !message.ok ? validationErrorId : undefined;
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    const data = new FormData(event.currentTarget);
    const fromEmail = String(data.get('fromEmail') ?? '').trim();
    const body = {
      ownership,
      ...(connector ? { connectorId: connector.id } : {}),
      smtpHost: String(data.get('smtpHost') ?? ''),
      smtpPort: Number(data.get('smtpPort')),
      smtpSecurityMode: 'STARTTLS_REQUIRED',
      smtpUser: String(data.get('smtpUser') ?? ''),
      smtpPass: String(data.get('smtpPass') ?? ''),
      imapHost: String(data.get('imapHost') ?? ''),
      imapPort: Number(data.get('imapPort')),
      imapSecurityMode: 'IMPLICIT_TLS',
      imapSsl: true,
      imapUser: String(data.get('imapUser') ?? ''),
      imapPass: String(data.get('imapPass') ?? ''),
      fromName: String(data.get('fromName') ?? ''),
      fromEmail,
    };
    try {
      await apiJson('/api/email/connectors/smtp', {
        method: 'POST',
        headers: mutationHeaders(),
        body: JSON.stringify(body),
      });
      setMessage({ ok: true, text: t.fallbackSaved });
      await onChanged();
    } catch (cause) {
      setMessage({ ok: false, text: errorMessage(cause, t.fallbackError) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="mt-4 rounded-lg border border-border-1 bg-surface-2/35">
      <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-text-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        {t.other}
      </summary>
      <div className="border-t border-border-1 p-4">
        <p className="text-sm text-text-3">{t.fallbackSummary}</p>
        <p className="mt-2 rounded-card border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-sm text-tone-attention-fg">
          {t.fallbackWarning}
        </p>
        <form onSubmit={(event) => void submit(event)} className="mt-4 grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${prefix}-smtp-host`} name="smtpHost" label={t.smtpHost} placeholder="smtp.example.com" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-smtp-port`} name="smtpPort" label={t.smtpPort} type="number" defaultValue="587" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-smtp-login`} name="smtpUser" label={t.smtpLogin} type="email" placeholder="user@example.com" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-smtp-password`} name="smtpPass" label={t.smtpPassword} type="password" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-imap-host`} name="imapHost" label={t.imapHost} placeholder="imap.example.com" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-imap-port`} name="imapPort" label={t.imapPort} type="number" defaultValue="993" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-imap-login`} name="imapUser" label={t.imapLogin} type="email" placeholder="user@example.com" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-imap-password`} name="imapPass" label={t.imapPassword} type="password" describedBy={describedBy} t={t} />
            <Field id={`${prefix}-from-name`} name="fromName" label={t.fromName} describedBy={describedBy} t={t} />
            <Field id={`${prefix}-from-email`} name="fromEmail" label={t.fromEmail} type="email" placeholder="user@example.com" defaultValue={connector?.canonicalEmail} describedBy={describedBy} t={t} />
          </div>
          <div>
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? t.verifying : t.saveVerify}
            </button>
          </div>
          {message ? (
            <p id={message.ok ? undefined : validationErrorId} role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-tone-success-fg' : 'text-tone-critical-fg'}`}>
              {message.text}
            </p>
          ) : null}
        </form>
      </div>
    </details>
  );
}

function Field({
  id,
  name,
  label,
  type = 'text',
  placeholder,
  defaultValue,
  describedBy,
}: {
  id: string;
  name: string;
  label: string;
  type?: string;
  placeholder?: string;
  defaultValue?: string;
  describedBy?: string;
  t: EmailSettingsCopy;
}) {
  return (
    <label htmlFor={id} className="text-sm text-text-2">
      <span className="font-medium">{label}</span>
      <input id={id} name={name} type={type} placeholder={placeholder} defaultValue={defaultValue} aria-describedby={describedBy} required className={`${inputClass} mt-1.5`} />
    </label>
  );
}

function Health({
  label,
  health,
  t,
}: {
  label: string;
  health: EmailConnectorView['readHealth'];
  t: EmailSettingsCopy;
}) {
  return (
    <div className="rounded-md bg-surface-2 px-2 py-1 text-center">
      <span className="block text-text-3">{label}</span>
      <span className="font-medium text-text-2">{healthLabel(health, t)}</span>
    </div>
  );
}

function StatusBadge({ ready, t }: { ready: boolean; t: EmailSettingsCopy }) {
  return (
    <span className={`rounded-tag px-2.5 py-1 text-xs font-semibold ${ready ? 'bg-tone-success-bg text-tone-success-fg' : 'bg-surface-2 text-text-3'}`}>
      {ready ? t.connected : t.notReady}
    </span>
  );
}

async function saveGrant(connectorId: string, body: Record<string, unknown>) {
  return apiJson(`/api/email/connectors/${connectorId}/grants`, {
    method: 'POST',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

async function apiJson<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: 'include', cache: 'no-store', ...init });
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  if (!response.ok) throw new Error(body?.message ?? `HTTP ${response.status}`);
  return body as T;
}

function mutationHeaders(): HeadersInit {
  return { 'Content-Type': 'application/json' };
}

function oauthMessage(status: string, t: EmailSettingsCopy) {
  return status === 'connected'
    ? t.oauthConnected
    : status === 'denied'
      ? t.oauthDenied
      : status === 'cancelled'
        ? t.oauthCancelled
        : status === 'expired'
          ? t.oauthExpired
          : status === 'wrong_account'
            ? t.oauthWrongAccount
            : status === 'unavailable'
              ? t.oauthUnavailable
              : t.oauthFailed;
}

function lifecycleLabel(lifecycle: EmailConnectorView['lifecycle'], t: EmailSettingsCopy) {
  if (lifecycle === 'ACTIVE') return t.connected;
  if (lifecycle === 'DEGRADED') return t.degraded;
  if (lifecycle === 'REAUTH_REQUIRED') return t.reauthRequired;
  if (lifecycle === 'LOCALLY_DISABLED') return t.disconnected;
  if (lifecycle === 'REVOCATION_PENDING') return t.disconnecting;
  if (lifecycle === 'MANUAL_ACTION_REQUIRED') return t.manualRequired;
  if (lifecycle === 'DISCONNECTED') return t.disconnected;
  return t.pending;
}

function healthLabel(health: EmailConnectorView['readHealth'], t: EmailSettingsCopy) {
  if (health === 'HEALTHY') return t.healthy;
  if (health === 'UNKNOWN') return t.unknown;
  if (health === 'BLOCKED') return t.blocked;
  return t.degraded;
}

function providerLabel(provider: EmailConnectorView['provider'], t: EmailSettingsCopy) {
  return provider === 'GOOGLE' ? t.google : provider === 'MICROSOFT' ? t.microsoft : t.other;
}

function oauthProviderLabel(provider: 'google' | 'microsoft', t: EmailSettingsCopy) {
  return provider === 'google' ? t.google : t.microsoft;
}

function isOperational(connector: EmailConnectorView) {
  return ['ACTIVE', 'DEGRADED'].includes(connector.lifecycle);
}

function isConnectorReady(connector: EmailConnectorView) {
  return (
    isOperational(connector) &&
    ['HEALTHY', 'DEGRADED'].includes(connector.readHealth) &&
    ['HEALTHY', 'DEGRADED'].includes(connector.sendHealth)
  );
}

function isEmail(value: string) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

function errorMessage(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : fallback;
}
