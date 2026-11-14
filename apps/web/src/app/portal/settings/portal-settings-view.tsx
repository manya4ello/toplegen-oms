"use client";
import { PortalTelegramLink } from './portal-telegram-link';

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/button";
import { Icon } from "@/components/icon";
import { useLocale } from "@/components/providers";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { LOCALES, isLocale, type Locale } from "@/lib/i18n";
import {
  getNewPasswordPolicyError,
  getNewPasswordPolicyMessage,
} from "@/lib/password-policy";

interface PortalSettingsViewProps {
  name: string;
  email: string;
  lang: string;
  telegramChatId: string | null;
}

interface PortalApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

interface CreatePortalApiTokenResponse {
  token: string;
  item: PortalApiTokenSummary;
}

const LANGUAGE_LABELS: Record<Locale, string> = {
  en: "English",
  ru: "Русский",
  he: "עברית",
};

const EXPIRY_OPTIONS = [
  { label: "90 days", value: 90 },
  { label: "180 days", value: 180 },
  { label: "365 days", value: 365 },
];

export function PortalSettingsView({
  name,
  email,
  lang,
  telegramChatId,
}: PortalSettingsViewProps) {
  const router = useRouter();
  const { locale, setLocale } = useLocale();
  const initialLocale: Locale = isLocale(lang) ? lang : locale;
  const [selectedLang, setSelectedLang] = useState<Locale>(initialLocale);

  const [saving, setSaving] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [prefMsg, setPrefMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [tokens, setTokens] = useState<PortalApiTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(true);
  const [tokenName, setTokenName] = useState("");
  const [tokenExpiryDays, setTokenExpiryDays] = useState(180);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [rawToken, setRawToken] = useState<string | null>(null);
  const [tokenMsg, setTokenMsg] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const activeTokenCount = useMemo(
    () => tokens.filter((token) => tokenState(token) === "active").length,
    [tokens],
  );

  const labels = {
    title: { en: "Settings", ru: "Настройки", he: "הגדרות" }[locale],
    subtitle: {
      en: "Account, language and notification preferences.",
      ru: "Учётная запись, язык и уведомления.",
      he: "חשבון, שפה והעדפות התראות.",
    }[locale],
    accountSection: { en: "Account", ru: "Учётная запись", he: "חשבון" }[
      locale
    ],
    nameLabel: { en: "Name", ru: "Имя", he: "שם" }[locale],
    emailLabel: { en: "Email", ru: "Email", he: "דוא״ל" }[locale],
    accountReadOnly: {
      en: "Account details are managed by your supplier — contact them to make changes.",
      ru: "Данные учётной записи управляет поставщик — свяжитесь с менеджером.",
      he: "פרטי החשבון מנוהלים על ידי הספק — פנה אליו לשינוי.",
    }[locale],
    prefsSection: { en: "Preferences", ru: "Предпочтения", he: "העדפות" }[
      locale
    ],
    themeLabel: { en: "Theme", ru: "Тема", he: "ערכת נושא" }[locale],
    interfaceLanguage: {
      en: "Interface language",
      ru: "Язык интерфейса",
      he: "שפת ממשק",
    }[locale],
    notifications: {
      en: "Telegram notifications",
      ru: "Telegram-уведомления",
      he: "התראות טלגרם",
    }[locale],
    telegramChatLabel: {
      en: "Telegram chat ID",
      ru: "Telegram chat ID",
      he: "מזהה צ׳אט בטלגרם",
    }[locale],
    save: { en: "Save", ru: "Сохранить", he: "שמור" }[locale],
    saving: { en: "Saving…", ru: "Сохранение…", he: "שומר…" }[locale],
    savedOk: { en: "Settings saved.", ru: "Настройки сохранены.", he: "נשמר." }[
      locale
    ],
    saveFailed: {
      en: "Failed to save.",
      ru: "Не удалось сохранить.",
      he: "שמירה נכשלה.",
    }[locale],
    passwordSection: {
      en: "Change password",
      ru: "Смена пароля",
      he: "שינוי סיסמה",
    }[locale],
    currentPwd: {
      en: "Current password",
      ru: "Текущий пароль",
      he: "סיסמה נוכחית",
    }[locale],
    newPwd: { en: "New password", ru: "Новый пароль", he: "סיסמה חדשה" }[
      locale
    ],
    confirmPwd: {
      en: "Confirm new password",
      ru: "Подтвердите новый пароль",
      he: "אישור סיסמה חדשה",
    }[locale],
    changePwd: { en: "Change password", ru: "Сменить пароль", he: "שנה סיסמה" }[
      locale
    ],
    passwordsDoNotMatch: {
      en: "Passwords do not match.",
      ru: "Пароли не совпадают.",
      he: "הסיסמאות אינן תואמות.",
    }[locale],
    passwordChanged: {
      en: "Password changed.",
      ru: "Пароль изменён.",
      he: "הסיסמה שונתה.",
    }[locale],
    apiTokensSection: { en: "API tokens", ru: "API tokens", he: "אסימוני API" }[
      locale
    ],
    apiTokensHint: {
      en: "Use portal API tokens to connect an external AI agent to your own orders, shipments, documents, balance and RFQs.",
      ru: "Используйте portal API token, чтобы подключить внешний AI к вашим заказам, отгрузкам, документам, балансу и RFQ.",
      he: "השתמש באסימוני API של הפורטל כדי לחבר סוכן AI חיצוני להזמנות, משלוחים, מסמכים, יתרה ו-RFQ שלך.",
    }[locale],
    tokenName: { en: "Token name", ru: "Название токена", he: "שם האסימון" }[
      locale
    ],
    tokenExpires: { en: "Expires", ru: "Срок действия", he: "תוקף" }[locale],
    createToken: { en: "Create token", ru: "Создать токен", he: "צור אסימון" }[
      locale
    ],
    creatingToken: { en: "Creating…", ru: "Создание…", he: "יוצר…" }[locale],
    tokenCreated: {
      en: "Token created. Copy it now.",
      ru: "Токен создан. Скопируйте его сейчас.",
      he: "האסימון נוצר. העתק אותו עכשיו.",
    }[locale],
    tokenRotated: {
      en: "Token rotated. Copy the new value now.",
      ru: "Токен ротирован. Скопируйте новое значение сейчас.",
      he: "האסימון הוחלף. העתק את הערך החדש עכשיו.",
    }[locale],
    tokenRequired: {
      en: "Token name is required.",
      ru: "Укажите название токена.",
      he: "נדרש שם אסימון.",
    }[locale],
    loadTokensFailed: {
      en: "Failed to load API tokens.",
      ru: "Не удалось загрузить API tokens.",
      he: "טעינת אסימוני API נכשלה.",
    }[locale],
    createTokenFailed: {
      en: "Failed to create API token.",
      ru: "Не удалось создать API token.",
      he: "יצירת אסימון API נכשלה.",
    }[locale],
    revokeTokenFailed: {
      en: "Failed to revoke API token.",
      ru: "Не удалось отозвать API token.",
      he: "ביטול אסימון API נכשל.",
    }[locale],
    rotateTokenFailed: {
      en: "Failed to rotate API token.",
      ru: "Не удалось ротировать API token.",
      he: "החלפת אסימון API נכשלה.",
    }[locale],
    tokenRevoked: {
      en: "Token revoked.",
      ru: "Токен отозван.",
      he: "האסימון בוטל.",
    }[locale],
    newTokenValue: {
      en: "New token value",
      ru: "Новое значение токена",
      he: "ערך אסימון חדש",
    }[locale],
    newTokenHint: {
      en: "This value is shown once. Store it before leaving this page.",
      ru: "Значение показывается один раз. Сохраните его до ухода со страницы.",
      he: "הערך מוצג פעם אחת בלבד. שמור אותו לפני היציאה מהדף.",
    }[locale],
    copy: { en: "Copy", ru: "Копировать", he: "העתק" }[locale],
    noTokens: {
      en: "No API tokens yet.",
      ru: "API tokens пока нет.",
      he: "אין עדיין אסימוני API.",
    }[locale],
    loading: { en: "Loading…", ru: "Загрузка…", he: "טוען…" }[locale],
    tokenStatus: { en: "Status", ru: "Статус", he: "סטטוס" }[locale],
    tokenPrefix: { en: "Prefix", ru: "Prefix", he: "תחילית" }[locale],
    tokenLastUsed: {
      en: "Last used",
      ru: "Последнее использование",
      he: "שימוש אחרון",
    }[locale],
    revoke: { en: "Revoke", ru: "Отозвать", he: "בטל" }[locale],
    rotate: { en: "Rotate", ru: "Ротировать", he: "החלף" }[locale],
  };

  async function loadTokens() {
    setTokensLoading(true);
    try {
      const res = await fetch("/api/portal-api-tokens", {
        credentials: "include",
      });
      const body = (await res.json().catch(() => null)) as {
        items?: PortalApiTokenSummary[];
        message?: string;
      } | null;
      if (!res.ok) throw new Error(body?.message ?? labels.loadTokensFailed);
      setTokens(body?.items ?? []);
    } catch (err) {
      setTokenMsg({
        ok: false,
        text: err instanceof Error ? err.message : labels.loadTokensFailed,
      });
    } finally {
      setTokensLoading(false);
    }
  }

  useEffect(() => {
    void loadTokens();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSavePrefs(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setPrefMsg(null);
    try {
      const res = await fetch("/api/portal-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lang: selectedLang,

        }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok) {
        setPrefMsg({ ok: false, text: body?.message ?? labels.saveFailed });
      } else {
        setPrefMsg({ ok: true, text: labels.savedOk });
        // BUG-113 fix: apply locale to client immediately, then refresh.
        if (selectedLang !== locale) setLocale(selectedLang);
        router.refresh();
      }
    } catch {
      setPrefMsg({ ok: false, text: labels.saveFailed });
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSavingPassword(true);
    setPwdMsg(null);
    const fd = new FormData(e.currentTarget);
    const currentPassword = String(fd.get("currentPassword") ?? "");
    const newPassword = String(fd.get("newPassword") ?? "");
    const confirm = String(fd.get("confirm") ?? "");
    if (newPassword !== confirm) {
      setPwdMsg({ ok: false, text: labels.passwordsDoNotMatch });
      setSavingPassword(false);
      return;
    }
    const passwordPolicyError = getNewPasswordPolicyError(newPassword);
    if (passwordPolicyError) {
      setPwdMsg({
        ok: false,
        text: getNewPasswordPolicyMessage(locale, passwordPolicyError),
      });
      setSavingPassword(false);
      return;
    }
    try {
      const res = await fetch("/api/portal-settings/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      setPwdMsg({
        ok: res.ok,
        text:
          body?.message ??
          (res.ok ? labels.passwordChanged : labels.saveFailed),
      });
      if (res.ok) (e.target as HTMLFormElement).reset();
    } catch {
      setPwdMsg({ ok: false, text: labels.saveFailed });
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = tokenName.trim();
    if (!trimmed) {
      setTokenMsg({ ok: false, text: labels.tokenRequired });
      return;
    }

    setTokenBusy(true);
    setRawToken(null);
    setTokenMsg(null);
    try {
      const res = await fetch("/api/portal-api-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name: trimmed, expiresInDays: tokenExpiryDays }),
      });
      const body = (await res
        .json()
        .catch(() => null)) as CreatePortalApiTokenResponse & {
        message?: string;
      };
      if (!res.ok) throw new Error(body?.message ?? labels.createTokenFailed);
      setTokens((current) => [body.item, ...current]);
      setRawToken(body.token);
      setTokenName("");
      setTokenMsg({ ok: true, text: labels.tokenCreated });
    } catch (err) {
      setTokenMsg({
        ok: false,
        text: err instanceof Error ? err.message : labels.createTokenFailed,
      });
    } finally {
      setTokenBusy(false);
    }
  }

  async function revokeToken(tokenId: string) {
    setTokenBusy(true);
    setTokenMsg(null);
    try {
      const res = await fetch(
        `/api/portal-api-tokens/${encodeURIComponent(tokenId)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const body = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (!res.ok) throw new Error(body?.message ?? labels.revokeTokenFailed);
      await loadTokens();
      setTokenMsg({ ok: true, text: labels.tokenRevoked });
    } catch (err) {
      setTokenMsg({
        ok: false,
        text: err instanceof Error ? err.message : labels.revokeTokenFailed,
      });
    } finally {
      setTokenBusy(false);
    }
  }

  async function rotateToken(tokenId: string) {
    setTokenBusy(true);
    setRawToken(null);
    setTokenMsg(null);
    try {
      const res = await fetch(
        `/api/portal-api-tokens/${encodeURIComponent(tokenId)}/rotate`,
        {
          method: "POST",
          credentials: "include",
        },
      );
      const body = (await res
        .json()
        .catch(() => null)) as CreatePortalApiTokenResponse & {
        message?: string;
      };
      if (!res.ok) throw new Error(body?.message ?? labels.rotateTokenFailed);
      await loadTokens();
      setRawToken(body.token);
      setTokenMsg({ ok: true, text: labels.tokenRotated });
    } catch (err) {
      setTokenMsg({
        ok: false,
        text: err instanceof Error ? err.message : labels.rotateTokenFailed,
      });
    } finally {
      setTokenBusy(false);
    }
  }

  return (
    <div style={{ flex: 1, overflowY: "auto", background: "var(--bg-canvas)" }}>
      <div style={{ padding: "20px 28px 12px" }}>
        <div
          style={{ fontSize: 11.5, color: "var(--text-3)", marginBottom: 6 }}
        >
          {{ en: "Account", ru: "Аккаунт", he: "חשבון" }[locale]}
        </div>
        <h1
          style={{
            fontSize: 22,
            fontWeight: 600,
            margin: 0,
            color: "var(--text-1)",
          }}
        >
          {labels.title}
        </h1>
        <div style={{ fontSize: 13, color: "var(--text-3)", marginTop: 4 }}>
          {labels.subtitle}
        </div>
      </div>

      <div
        style={{
          padding: "4px 28px 28px",
          maxWidth: 720,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <Card>
          <SectionLabel>{labels.accountSection}</SectionLabel>
          <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
            <Row label={labels.nameLabel}>{name}</Row>
            <Row label={labels.emailLabel}>{email}</Row>
          </div>
          <div
            style={{ marginTop: 10, fontSize: 11.5, color: "var(--text-3)" }}
          >
            {labels.accountReadOnly}
          </div>
        </Card>

        <Card>
          <SectionLabel>{labels.prefsSection}</SectionLabel>
          <form
            onSubmit={handleSavePrefs}
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
          >
            <Field label={labels.interfaceLanguage}>
              <select
                value={selectedLang}
                onChange={(e) => {
                  const next = e.target.value;
                  if (isLocale(next)) setSelectedLang(next);
                }}
                style={selectStyle}
              >
                {LOCALES.map((l) => (
                  <option key={l} value={l}>
                    {LANGUAGE_LABELS[l]}
                  </option>
                ))}
              </select>
            </Field>

            {/* FEAT-116: theme switcher (light/dark/dusk), same shared provider
                as the internal app; applies instantly + persists per browser. */}
            <Field label={labels.themeLabel}>
              <ThemeSwitcher />
            </Field>

            <div>
              <SectionLabel small>{labels.notifications}</SectionLabel>
              <PortalTelegramLink />
            </div>

            {prefMsg && (
              <Inline tone={prefMsg.ok ? "success" : "critical"}>
                {prefMsg.text}
              </Inline>
            )}

            <div style={{ display: "flex" }}>
              <Button variant="primary" disabled={saving}>
                {saving ? labels.saving : labels.save}
              </Button>
            </div>
          </form>
        </Card>

        <Card>
          <SectionLabel>{labels.passwordSection}</SectionLabel>
          <form
            onSubmit={handleChangePassword}
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
          >
            <Field label={labels.currentPwd}>
              <input
                type="password"
                name="currentPassword"
                required
                autoComplete="current-password"
                style={inputStyle}
              />
            </Field>
            <Field label={labels.newPwd}>
              <input
                type="password"
                name="newPassword"
                required
                autoComplete="new-password"
                aria-describedby="portal-settings-password-hint"
                style={inputStyle}
              />
              <span id="portal-settings-password-hint" style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                {getNewPasswordPolicyMessage(locale)}
              </span>
            </Field>
            <Field label={labels.confirmPwd}>
              <input
                type="password"
                name="confirm"
                required
                autoComplete="new-password"
                style={inputStyle}
              />
            </Field>

            {pwdMsg && (
              <Inline tone={pwdMsg.ok ? "success" : "critical"}>
                {pwdMsg.text}
              </Inline>
            )}

            <div style={{ display: "flex" }}>
              <Button
                leftIcon={<Icon name="lock" size={13} />}
                disabled={savingPassword}
              >
                {savingPassword ? labels.saving : labels.changePwd}
              </Button>
            </div>
          </form>
        </Card>

        <Card>
          <SectionLabel>{labels.apiTokensSection}</SectionLabel>
          <div
            style={{ fontSize: 11.5, color: "var(--text-3)", marginBottom: 12 }}
          >
            {labels.apiTokensHint}
          </div>

          {tokenMsg && (
            <Inline tone={tokenMsg.ok ? "success" : "critical"}>
              {tokenMsg.text}
            </Inline>
          )}

          {rawToken && (
            <div
              style={{
                marginTop: 12,
                padding: 12,
                borderRadius: 6,
                border: "1px solid var(--tone-attention-bd)",
                background: "var(--tone-attention-bg)",
                color: "var(--tone-attention-fg)",
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                {labels.newTokenValue}
              </div>
              <div style={{ marginTop: 3, fontSize: 11.5 }}>
                {labels.newTokenHint}
              </div>
              <code
                style={{
                  display: "block",
                  marginTop: 10,
                  overflowX: "auto",
                  borderRadius: 4,
                  border: "1px solid var(--border-2)",
                  background: "var(--bg-surface)",
                  padding: "8px 10px",
                  color: "var(--text-1)",
                  fontSize: 12,
                }}
              >
                {rawToken}
              </code>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(rawToken)}
                style={linkButtonStyle}
              >
                {labels.copy}
              </button>
            </div>
          )}

          <form
            onSubmit={handleCreateToken}
            style={{ display: "grid", gap: 12, marginTop: 14 }}
          >
            <Field label={labels.tokenName}>
              <input
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                maxLength={80}
                placeholder="Claude portal helper"
                style={inputStyle}
              />
            </Field>
            <Field label={labels.tokenExpires}>
              <select
                value={tokenExpiryDays}
                onChange={(e) => setTokenExpiryDays(Number(e.target.value))}
                style={selectStyle}
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Button
                leftIcon={<Icon name="link" size={13} />}
                disabled={tokenBusy}
              >
                {tokenBusy ? labels.creatingToken : labels.createToken}
              </Button>
              <span style={{ fontSize: 12, color: "var(--text-3)" }}>
                {activeTokenCount} active
              </span>
            </div>
          </form>

          <div style={{ marginTop: 18, overflowX: "auto" }}>
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: 12.5,
              }}
            >
              <thead style={{ color: "var(--text-3)", textAlign: "left" }}>
                <tr>
                  <th style={thStyle}>{labels.tokenName}</th>
                  <th style={thStyle}>{labels.tokenPrefix}</th>
                  <th style={thStyle}>{labels.tokenLastUsed}</th>
                  <th style={thStyle}>{labels.tokenExpires}</th>
                  <th style={thStyle}>{labels.tokenStatus}</th>
                  <th style={thStyle} />
                </tr>
              </thead>
              <tbody>
                {tokensLoading ? (
                  <tr>
                    <td style={tdStyle} colSpan={6}>
                      {labels.loading}
                    </td>
                  </tr>
                ) : tokens.length === 0 ? (
                  <tr>
                    <td style={tdStyle} colSpan={6}>
                      {labels.noTokens}
                    </td>
                  </tr>
                ) : (
                  tokens.map((token) => {
                    const state = tokenState(token);
                    return (
                      <tr key={token.id}>
                        <td style={tdStyle}>{token.name}</td>
                        <td style={tdStyle}>
                          <code>{token.prefix}</code>
                        </td>
                        <td style={tdStyle}>{formatDate(token.lastUsedAt)}</td>
                        <td style={tdStyle}>{formatDate(token.expiresAt)}</td>
                        <td style={tdStyle}>{state}</td>
                        <td
                          style={{
                            ...tdStyle,
                            textAlign: "right",
                            whiteSpace: "nowrap",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => void rotateToken(token.id)}
                            disabled={tokenBusy}
                            style={linkButtonStyle}
                          >
                            {labels.rotate}
                          </button>
                          {state === "active" && (
                            <button
                              type="button"
                              onClick={() => void revokeToken(token.id)}
                              disabled={tokenBusy}
                              style={dangerLinkButtonStyle}
                            >
                              {labels.revoke}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}

function formatDate(value: string | null): string {
  if (!value) return "Never";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function tokenState(
  token: PortalApiTokenSummary,
): "active" | "revoked" | "expired" {
  if (token.revokedAt) return "revoked";
  if (new Date(token.expiresAt).getTime() < Date.now()) return "expired";
  return "active";
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-1)",
        borderRadius: 8,
        padding: 16,
      }}
    >
      {children}
    </div>
  );
}

function SectionLabel({
  children,
  small,
}: {
  children: React.ReactNode;
  small?: boolean;
}) {
  return (
    <div
      style={{
        fontSize: small ? 10.5 : 11,
        color: "var(--text-3)",
        textTransform: "uppercase",
        letterSpacing: 0.6,
        fontWeight: 600,
        marginBottom: small ? 4 : 12,
      }}
    >
      {children}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        fontSize: 13,
        color: "var(--text-2)",
      }}
    >
      <span style={{ fontWeight: 500, color: "var(--text-1)" }}>{label}</span>
      {children}
    </label>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "baseline",
      }}
    >
      <span style={{ color: "var(--text-3)" }}>{label}</span>
      <span style={{ color: "var(--text-1)", fontWeight: 500 }}>
        {children}
      </span>
    </div>
  );
}

function Inline({
  tone,
  children,
}: {
  tone: "success" | "critical";
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        padding: "8px 10px",
        borderRadius: 4,
        background: `var(--tone-${tone}-bg)`,
        color: `var(--tone-${tone}-fg)`,
        border: `1px solid var(--tone-${tone}-bd)`,
        fontSize: 12.5,
      }}
    >
      {children}
    </div>
  );
}

const inputStyle: CSSProperties = {
  width: "100%",
  height: 34,
  padding: "0 10px",
  border: "1px solid var(--border-2)",
  borderRadius: 6,
  background: "var(--bg-surface)",
  color: "var(--text-1)",
  fontSize: 13,
  outline: "none",
};

const selectStyle: CSSProperties = {
  ...inputStyle,
  cursor: "pointer",
};

const thStyle: CSSProperties = {
  borderBottom: "1px solid var(--border-1)",
  padding: "8px 6px",
  fontWeight: 600,
};

const tdStyle: CSSProperties = {
  borderBottom: "1px solid var(--border-1)",
  padding: "9px 6px",
  color: "var(--text-2)",
  verticalAlign: "middle",
};

const linkButtonStyle: CSSProperties = {
  border: 0,
  background: "transparent",
  color: "var(--tone-info-fg)",
  cursor: "pointer",
  padding: "4px 6px",
  fontSize: 12.5,
};

const dangerLinkButtonStyle: CSSProperties = {
  ...linkButtonStyle,
  color: "var(--tone-critical-fg)",
};
