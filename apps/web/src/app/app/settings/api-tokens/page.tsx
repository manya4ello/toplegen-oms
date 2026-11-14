'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useLocale } from '@/components/providers';
import type { Locale } from '@/lib/i18n';
import { buildAiConnectionHandoff } from './ai-connection-handoff';
import { OAuthTransition, OAUTH_TRANSITION_COPY } from './oauth-transition';

interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

interface AiConnection {
  refreshPolicy?: string | null;
  id: string;
  clientName: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

interface CreateApiTokenResponse {
  token: string;
  item: ApiTokenSummary;
}

const EXPIRY_OPTIONS = [90, 180, 365] as const;
type AiClientKey = 'openclaw' | 'claude' | 'chatgpt' | 'other';

interface AiClientGuide {
  label: string;
  availability: string;
  steps: readonly string[];
  note: string;
  docsUrl?: string;
}

const CLIENT_GUIDES = {
  ru: {
    openclaw: {
      label: 'OpenClaw',
      availability: 'Самостоятельное подключение через Control UI',
      steps: [
        'В OpenClaw откройте Settings → MCP и нажмите Add server.',
        'Укажите имя Toplegen, выберите Streamable HTTP и вставьте адрес MCP, показанный слева.',
        'Выберите OAuth, сохраните сервер и откройте предложенную страницу входа.',
        'Войдите в Toplegen, проверьте свой аккаунт и подтвердите доступ.',
      ],
      note: 'Если в OpenClaw нет Settings → MCP или выбора OAuth, установку должен обновить администратор. API-токен для обхода создавать не нужно.',
      docsUrl: 'https://docs.openclaw.ai/tools/mcp',
    },
    claude: {
      label: 'Claude',
      availability: 'Доступно в Claude, Claude Desktop и Cowork',
      steps: [
        'В Claude откройте Customize → Connectors.',
        'Нажмите + → Add custom connector и вставьте адрес MCP, показанный слева.',
        'Нажмите Add, затем Connect.',
        'Войдите в Toplegen, проверьте свой аккаунт и подтвердите доступ.',
      ],
      note: 'В Team и Enterprise сначала коннектор добавляет владелец организации, а сотрудники затем нажимают Connect.',
      docsUrl: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
    },
    chatgpt: {
      label: 'ChatGPT',
      availability: 'Для рабочих пространств Business и Enterprise/Edu',
      steps: [
        'Администратор включает Developer mode в настройках рабочего пространства.',
        'Откройте Settings → Apps → Create и вставьте адрес MCP, показанный слева.',
        'Запустите Scan tools и завершите предложенный вход через OAuth.',
        'После проверки нажмите Create и включите приложение Toplegen в чате.',
      ],
      note: 'Если пункта Create нет, ваш тариф или роль не позволяют добавлять собственные MCP-приложения. Это ограничение ChatGPT, а не Toplegen.',
      docsUrl: 'https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta',
    },
    other: {
      label: 'Другой клиент',
      availability: 'Нужна поддержка remote MCP и OAuth',
      steps: [
        'Найдите в клиенте раздел MCP, Connectors, Apps или Integrations.',
        'Добавьте удалённый сервер типа Streamable HTTP и вставьте адрес MCP, показанный слева.',
        'Выберите OAuth или автоматический вход — не ручной Bearer-токен.',
        'Войдите в Toplegen и подтвердите доступ.',
      ],
      note: 'Если клиент останавливается на 401 и просит токен, он не поддерживает нужный сценарий. Обратитесь к администратору и не создавайте персональный API-токен.',
    },
  },
  en: {
    openclaw: {
      label: 'OpenClaw', availability: 'Self-service through Control UI',
      steps: ['In OpenClaw, open Settings → MCP and select Add server.', 'Name it Toplegen, choose Streamable HTTP, and paste the MCP address shown on the left.', 'Choose OAuth, save the server, and open the sign-in page.', 'Sign in to Toplegen, verify your account, and approve access.'],
      note: 'If Settings → MCP or OAuth is missing, an administrator must update OpenClaw. Do not create an API token as a workaround.', docsUrl: 'https://docs.openclaw.ai/tools/mcp',
    },
    claude: {
      label: 'Claude', availability: 'Available in Claude, Claude Desktop, and Cowork',
      steps: ['Open Customize → Connectors in Claude.', 'Select + → Add custom connector and paste the MCP address shown on the left.', 'Select Add, then Connect.', 'Sign in to Toplegen, verify your account, and approve access.'],
      note: 'On Team and Enterprise, an organization Owner adds the connector first; members then select Connect.', docsUrl: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
    },
    chatgpt: {
      label: 'ChatGPT', availability: 'For Business and Enterprise/Edu workspaces',
      steps: ['An administrator enables Developer mode in workspace settings.', 'Open Settings → Apps → Create and paste the MCP address shown on the left.', 'Run Scan tools and complete the OAuth sign-in.', 'After validation, select Create and enable the Toplegen app in a chat.'],
      note: 'If Create is unavailable, your plan or role cannot add custom MCP apps. This is a ChatGPT limitation, not a Toplegen error.', docsUrl: 'https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta',
    },
    other: {
      label: 'Other client', availability: 'Remote MCP and OAuth support required',
      steps: ['Find MCP, Connectors, Apps, or Integrations in the client.', 'Add a remote Streamable HTTP server and paste the MCP address shown on the left.', 'Choose OAuth or automatic sign-in, not a manual Bearer token.', 'Sign in to Toplegen and approve access.'],
      note: 'If the client stops at 401 and asks for a token, it does not support this flow. Contact an administrator and do not create a personal API token.',
    },
  },
  he: {
    openclaw: {
      label: 'OpenClaw', availability: 'חיבור עצמי דרך Control UI',
      steps: ['ב-OpenClaw פתחו Settings → MCP ובחרו Add server.', 'תנו לשרת את השם Toplegen, בחרו Streamable HTTP והדביקו את כתובת ה-MCP שמוצגת משמאל.', 'בחרו OAuth, שמרו ופתחו את עמוד הכניסה.', 'היכנסו ל-Toplegen, בדקו את החשבון ואשרו גישה.'],
      note: 'אם Settings → MCP או OAuth אינם קיימים, מנהל המערכת צריך לעדכן את OpenClaw. אין ליצור API token כפתרון עוקף.', docsUrl: 'https://docs.openclaw.ai/tools/mcp',
    },
    claude: {
      label: 'Claude', availability: 'זמין ב-Claude, Claude Desktop ו-Cowork',
      steps: ['פתחו Customize → Connectors ב-Claude.', 'בחרו + → Add custom connector והדביקו את כתובת ה-MCP.', 'בחרו Add ואז Connect.', 'היכנסו ל-Toplegen ואשרו גישה.'],
      note: 'ב-Team וב-Enterprise בעל הארגון מוסיף תחילה את המחבר, ולאחר מכן העובדים בוחרים Connect.', docsUrl: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
    },
    chatgpt: {
      label: 'ChatGPT', availability: 'לסביבות Business ו-Enterprise/Edu',
      steps: ['מנהל מפעיל Developer mode בהגדרות סביבת העבודה.', 'פתחו Settings → Apps → Create והדביקו את כתובת ה-MCP.', 'הפעילו Scan tools והשלימו כניסה ב-OAuth.', 'לאחר הבדיקה בחרו Create והפעילו את Toplegen בצ׳אט.'],
      note: 'אם Create אינו קיים, התוכנית או התפקיד אינם מאפשרים MCP מותאם. זו מגבלה של ChatGPT.', docsUrl: 'https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta',
    },
    other: {
      label: 'לקוח אחר', availability: 'נדרשת תמיכה ב-remote MCP וב-OAuth',
      steps: ['מצאו MCP, Connectors, Apps או Integrations.', 'הוסיפו שרת Streamable HTTP מרוחק והדביקו את כתובת ה-MCP.', 'בחרו OAuth או כניסה אוטומטית, לא Bearer token ידני.', 'היכנסו ל-Toplegen ואשרו גישה.'],
      note: 'אם הלקוח נעצר ב-401 ומבקש token, הוא אינו תומך בתהליך. פנו למנהל ואל תיצרו API token אישי.',
    },
  },
} satisfies Record<Locale, Record<AiClientKey, AiClientGuide>>;

const COPY = {
  ru: {
    eyebrow: 'Настройки · Подключения', title: 'ИИ и API',
    intro: 'Подключайте ИИ-сервисы к своему аккаунту Toplegen без ручных токенов и локальной установки.',
    aiTitle: 'Подключение внешнего ИИ', aiBody: 'Добавьте этот адрес как удалённый MCP-сервер в вашем ИИ-клиенте. Toplegen откроет безопасный вход и покажет, какой аккаунт получает доступ.',
    endpoint: 'Адрес MCP', copy: 'Копировать', copied: 'Скопировано',
    handoffTitle: 'Пусть ваш ИИ поможет с подключением', handoffBody: 'Скопируйте готовую инструкцию и отправьте её в чат с ИИ. Он определит свой клиент, проведёт вас по точным шагам и оставит вам только безопасный вход и подтверждение доступа.',
    copyForAi: 'Скопировать инструкцию для ИИ', copiedForAi: 'Инструкция скопирована', previewHandoff: 'Посмотреть текст инструкции',
    chooseClient: 'Где вы хотите использовать Toplegen?', officialGuide: 'Официальная инструкция', connectedProof: 'Готово, когда этот клиент появится ниже в списке «Подключённые ИИ-клиенты».',
    oauthExpected: 'После добавления адреса должен открыться вход Toplegen. Если клиент просит вручную указать Bearer-токен, его режим remote MCP не поддерживает OAuth — не создавайте для него API-токен.',
    connected: 'Подключённые ИИ-клиенты', noneConnected: 'Подключений пока нет. Они появятся после подтверждения доступа в Toplegen.',
    connectedOn: 'Подключён', lastUsed: 'Последнее использование', never: 'Никогда', disconnect: 'Отключить',
    developer: 'Доступ для разработчиков', developerBody: 'Персональные API-токены нужны только для собственной интеграции. Для ChatGPT, Claude и других MCP-клиентов используйте подключение выше.',
    create: 'Создать токен', name: 'Название', namePlaceholder: 'Собственная интеграция', expires: 'Срок действия', days: 'дней', creating: 'Создание…', tokens: 'API-токены',
    tokenName: 'Название', prefix: 'Префикс', status: 'Статус', actions: 'Действия', active: 'Активен', expired: 'Истёк', revoked: 'Отозван', rotate: 'Заменить', revoke: 'Отозвать',
    noTokens: 'API-токенов пока нет.', loading: 'Загрузка…', newToken: 'Новый API-токен', tokenOnce: 'Он показан один раз. Скопируйте его сейчас.',
    tokenRequired: 'Укажите название токена.', tokenCreated: 'Токен создан. Скопируйте его сейчас.', tokenRevoked: 'Токен отозван.', tokenRotated: 'Токен заменён. Скопируйте новое значение.', loadError: 'Не удалось загрузить подключения.',
    disconnectTitle: 'Отключить ИИ-клиент?', disconnectBody: 'Клиент сразу потеряет доступ к вашему аккаунту Toplegen.', revokeTitle: 'Отозвать API-токен?', revokeBody: 'Интеграция с этим токеном сразу потеряет доступ. Действие нельзя отменить.', cancel: 'Отмена',
  },
  en: {
    eyebrow: 'Settings · Connections', title: 'AI & API',
    intro: 'Connect AI services to your Toplegen account without manual tokens or local installation.',
    aiTitle: 'Connect external AI', aiBody: 'Add this address as a remote MCP server in your AI client. Toplegen will open a secure sign-in and show which account is granting access.',
    endpoint: 'MCP address', copy: 'Copy', copied: 'Copied',
    handoffTitle: 'Let your AI help with setup', handoffBody: 'Copy the ready-made instruction and send it in your AI chat. It will identify its client, guide you through the exact steps, and leave only secure sign-in and access approval to you.',
    copyForAi: 'Copy instructions for AI', copiedForAi: 'Instructions copied', previewHandoff: 'Preview instructions',
    chooseClient: 'Where do you want to use Toplegen?', officialGuide: 'Official instructions', connectedProof: 'You are done when this client appears below under Connected AI clients.',
    oauthExpected: 'Adding the address must open Toplegen sign-in. If the client asks you to enter a Bearer token manually, its remote-MCP mode does not support OAuth — do not create an API token for it.',
    connected: 'Connected AI clients', noneConnected: 'No connections yet. They appear after you approve access in Toplegen.',
    connectedOn: 'Connected', lastUsed: 'Last used', never: 'Never', disconnect: 'Disconnect',
    developer: 'Developer access', developerBody: 'Personal API tokens are only for custom integrations. Use the connection above for ChatGPT, Claude, and other MCP clients.',
    create: 'Create token', name: 'Name', namePlaceholder: 'Custom integration', expires: 'Expires', days: 'days', creating: 'Creating…', tokens: 'API tokens',
    tokenName: 'Name', prefix: 'Prefix', status: 'Status', actions: 'Actions', active: 'Active', expired: 'Expired', revoked: 'Revoked', rotate: 'Rotate', revoke: 'Revoke',
    noTokens: 'No API tokens yet.', loading: 'Loading…', newToken: 'New API token', tokenOnce: 'It is shown once. Copy it now.',
    tokenRequired: 'Token name is required.', tokenCreated: 'Token created. Copy it now.', tokenRevoked: 'Token revoked.', tokenRotated: 'Token rotated. Copy the new value.', loadError: 'Unable to load connections.',
    disconnectTitle: 'Disconnect this AI client?', disconnectBody: 'The client will immediately lose access to your Toplegen account.', revokeTitle: 'Revoke this API token?', revokeBody: 'The integration using this token will immediately lose access. This cannot be undone.', cancel: 'Cancel',
  },
  he: {
    eyebrow: 'הגדרות · חיבורים', title: 'AI ו-API',
    intro: 'חברו שירותי AI לחשבון Toplegen ללא אסימונים ידניים או התקנה מקומית.',
    aiTitle: 'חיבור AI חיצוני', aiBody: 'הוסיפו כתובת זו כשרת MCP מרוחק בלקוח ה-AI. Toplegen יפתח כניסה מאובטחת ויציג איזה חשבון מעניק גישה.',
    endpoint: 'כתובת MCP', copy: 'העתקה', copied: 'הועתק',
    handoffTitle: 'תנו ל-AI לעזור בחיבור', handoffBody: 'העתיקו את ההוראות המוכנות ושלחו אותן בצ׳אט עם ה-AI. הוא יזהה את הלקוח, ידריך אתכם בשלבים המדויקים וישאיר לכם רק כניסה מאובטחת ואישור גישה.',
    copyForAi: 'העתקת הוראות ל-AI', copiedForAi: 'ההוראות הועתקו', previewHandoff: 'הצגת ההוראות',
    chooseClient: 'איפה תרצו להשתמש ב-Toplegen?', officialGuide: 'הוראות רשמיות', connectedProof: 'החיבור הושלם כאשר הלקוח מופיע למטה ברשימת לקוחות ה-AI המחוברים.',
    oauthExpected: 'הוספת הכתובת אמורה לפתוח את הכניסה ל-Toplegen. אם הלקוח מבקש להזין ידנית Bearer token, מצב ה-remote MCP שלו אינו תומך ב-OAuth — אין ליצור עבורו API token.',
    connected: 'לקוחות AI מחוברים', noneConnected: 'אין חיבורים עדיין. הם יופיעו לאחר אישור הגישה ב-Toplegen.',
    connectedOn: 'חובר', lastUsed: 'שימוש אחרון', never: 'אף פעם', disconnect: 'ניתוק',
    developer: 'גישה למפתחים', developerBody: 'אסימוני API אישיים מיועדים רק לאינטגרציות מותאמות. עבור לקוחות MCP השתמשו בחיבור למעלה.',
    create: 'יצירת אסימון', name: 'שם', namePlaceholder: 'אינטגרציה מותאמת', expires: 'תוקף', days: 'ימים', creating: 'יוצר…', tokens: 'אסימוני API',
    tokenName: 'שם', prefix: 'קידומת', status: 'מצב', actions: 'פעולות', active: 'פעיל', expired: 'פג תוקף', revoked: 'בוטל', rotate: 'החלפה', revoke: 'ביטול',
    noTokens: 'אין אסימוני API.', loading: 'טוען…', newToken: 'אסימון API חדש', tokenOnce: 'הוא מוצג פעם אחת. העתיקו אותו עכשיו.',
    tokenRequired: 'יש להזין שם אסימון.', tokenCreated: 'האסימון נוצר. העתיקו אותו עכשיו.', tokenRevoked: 'האסימון בוטל.', tokenRotated: 'האסימון הוחלף. העתיקו את הערך החדש.', loadError: 'לא ניתן לטעון את החיבורים.',
    disconnectTitle: 'לנתק לקוח AI?', disconnectBody: 'הלקוח יאבד מיד את הגישה לחשבון Toplegen.', revokeTitle: 'לבטל את אסימון ה-API?', revokeBody: 'האינטגרציה תאבד מיד את הגישה. לא ניתן לבטל פעולה זו.', cancel: 'ביטול',
  },
} satisfies Record<Locale, Record<string, string>>;

function tokenState(token: ApiTokenSummary): 'active' | 'revoked' | 'expired' {
  if (token.revokedAt) return 'revoked';
  if (new Date(token.expiresAt).getTime() < Date.now()) return 'expired';
  return 'active';
}

export default function ApiTokensSettingsPage() {
  const { locale } = useLocale();
  const c = COPY[locale];
  const [tokens, setTokens] = useState<ApiTokenSummary[]>([]);
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [resourceUrl, setResourceUrl] = useState('https://api.toplegen.com/mcp');
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(180);
  const [creating, setCreating] = useState(false);
  const [rawToken, setRawToken] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'endpoint' | 'handoff' | 'token' | null>(null);
  const [selectedClient, setSelectedClient] = useState<AiClientKey>('openclaw');
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const loadGeneration = useRef(0);
  const actor = useRef<string | null>(null);

  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);
  const formatDate = (value: string | null) => value ? date.format(new Date(value)) : c.never as string;
  const clientGuides = CLIENT_GUIDES[locale];
  const selectedGuide: AiClientGuide = clientGuides[selectedClient];
  const handoffPrompt = useMemo(
    () => buildAiConnectionHandoff(locale, resourceUrl),
    [locale, resourceUrl],
  );

  async function readActor() {
    const res = await fetch('/api/proxy/auth/me', { credentials: 'include', cache: 'no-store' });
    const data = await res.json().catch(() => null) as { user?: { id: string; tenantId: string } } | null;
    if (!res.ok || !data?.user?.id || !data.user.tenantId) throw new Error(c.loadError as string);
    return `${data.user.tenantId}:${data.user.id}`;
  }

  async function loadData() {
    const generation = ++loadGeneration.current;
    const previousActor = actor.current;
    setLoading(true); setLoadFailed(false); setMessage(null);
    setConnections([]); setTokens([]);
    setConfirmDisconnectId(null); setConfirmRevokeId(null);
    actor.current = null;
    try {
      const identity = await readActor();
      if (generation !== loadGeneration.current) return;
      if (identity !== previousActor) setRawToken(null);
      const [tokenRes, connectionRes] = await Promise.all([
        fetch('/api/api-tokens', { credentials: 'include', cache: 'no-store' }),
        fetch('/api/proxy/oauth/connections', { credentials: 'include', cache: 'no-store' }),
      ]);
      const tokenData = await tokenRes.json().catch(() => null) as { items?: ApiTokenSummary[]; message?: string } | null;
      const connectionData = await connectionRes.json().catch(() => null) as { items?: AiConnection[]; resourceUrl?: string; message?: string } | null;
      if (!tokenRes.ok) throw new Error(tokenData?.message ?? c.loadError as string);
      if (!connectionRes.ok) throw new Error(connectionData?.message ?? c.loadError as string);
      if (generation !== loadGeneration.current) return;
      actor.current = identity;
      setTokens(tokenData?.items ?? []);
      setConnections(connectionData?.items ?? []);
      if (connectionData?.resourceUrl) setResourceUrl(connectionData.resourceUrl);
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      actor.current = null; setConnections([]); setTokens([]); setRawToken(null); setLoadFailed(true);
      setMessage({ type: 'err', text: error instanceof Error ? error.message : c.loadError as string });
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
    const refresh = () => { setRawToken(null); void loadData(); };
    window.addEventListener('focus', refresh);
    return () => { ++loadGeneration.current; window.removeEventListener('focus', refresh); };
  }, []);

  async function createToken() {
    const trimmed = name.trim();
    if (!trimmed) return setMessage({ type: 'err', text: c.tokenRequired as string });
    setCreating(true); setMessage(null); setRawToken(null);
    try {
      const res = await fetch('/api/api-tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ name: trimmed, expiresInDays }) });
      const data = await res.json().catch(() => null) as (CreateApiTokenResponse & { message?: string }) | null;
      if (!res.ok || !data?.item || !data.token) throw new Error(data?.message ?? c.loadError as string);
      setTokens((current) => [data.item, ...current]); setRawToken(data.token); setName('');
      setMessage({ type: 'ok', text: c.tokenCreated as string });
    } catch (error) { setMessage({ type: 'err', text: error instanceof Error ? error.message : c.loadError as string }); }
    finally { setCreating(false); }
  }

  async function revokeToken(id: string) {
    const res = await fetch(`/api/api-tokens/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' });
    if (!res.ok) return setMessage({ type: 'err', text: c.loadError as string });
    setMessage({ type: 'ok', text: c.tokenRevoked as string }); await loadData();
  }

  async function rotateToken(id: string) {
    const res = await fetch(`/api/api-tokens/${encodeURIComponent(id)}/rotate`, { method: 'POST', credentials: 'include' });
    const data = await res.json().catch(() => null) as CreateApiTokenResponse | null;
    if (!res.ok || !data?.token) return setMessage({ type: 'err', text: c.loadError as string });
    setRawToken(data.token); setMessage({ type: 'ok', text: c.tokenRotated as string }); await loadData();
  }

  async function disconnect(id: string) {
    const expectedActor = actor.current;
    try {
      if (!expectedActor || expectedActor !== await readActor()) {
        await loadData();
        return;
      }
      const res = await fetch(`/api/proxy/oauth/connections/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' });
      if (!res.ok) throw new Error(c.loadError as string);
      setConnections((current) => current.filter((item) => item.id !== id));
    } catch {
      setConnections([]); setConfirmDisconnectId(null); setLoadFailed(true);
      setMessage({ type: 'err', text: c.loadError as string });
    }
  }

  async function copyValue(value: string, target: 'endpoint' | 'handoff' | 'token') {
    await navigator.clipboard.writeText(value);
    setCopiedTarget(target);
    window.setTimeout(() => setCopiedTarget((current) => current === target ? null : current), 1600);
  }

  return (
    <main className="page-bg min-h-screen min-w-0 w-full px-4 py-6 text-text-1 sm:px-6 lg:px-8">
      <div className="mx-auto grid w-full min-w-0 max-w-6xl grid-cols-[minmax(0,1fr)] gap-5">
        <header>
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-text-3">{c.eyebrow}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-[-0.02em] sm:text-3xl">{c.title}</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-text-2">{c.intro}</p>
        </header>

        {message && <div role="status" className={`rounded-md border px-4 py-3 text-sm ${message.type === 'ok' ? 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg' : 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg'}`}>{message.text}</div>}

        <section className="min-w-0 max-w-full rounded-lg border border-border-1 bg-surface p-5 shadow-sm">
          <div className="-mx-5 -mt-5 mb-5 border-b border-ai-border bg-ai-tint px-5 py-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="max-w-2xl">
                <h2 className="text-base font-semibold text-text-1">{c.handoffTitle}</h2>
                <p className="mt-1 text-sm leading-6 text-text-2">{c.handoffBody}</p>
              </div>
              <button
                type="button"
                onClick={() => void copyValue(handoffPrompt, 'handoff')}
                className="shrink-0 rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border focus-visible:ring-offset-2"
              >
                {copiedTarget === 'handoff' ? c.copiedForAi : c.copyForAi}
              </button>
            </div>
            <details className="mt-3">
              <summary className="w-fit cursor-pointer text-xs font-medium text-ai-fg underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{c.previewHandoff}</summary>
              <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-surface px-3 py-3 text-xs leading-5 text-text-2" dir={locale === 'he' ? 'rtl' : 'ltr'}>{handoffPrompt}</pre>
            </details>
          </div>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,0.8fr)_minmax(320px,1.2fr)]">
            <div>
              <h2 className="text-base font-semibold">{c.aiTitle}</h2>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-text-2">{c.aiBody}</p>
              <label className="mt-4 block text-xs font-medium uppercase tracking-wide text-text-3">{c.endpoint}</label>
              <div className="mt-1.5 flex min-w-0 items-center gap-2 rounded-md border border-border-2 bg-surface-2 p-1.5 ps-3">
                <code className="min-w-0 flex-1 truncate text-sm" dir="ltr">{resourceUrl}</code>
                <button type="button" onClick={() => void copyValue(resourceUrl, 'endpoint')} className="shrink-0 rounded-md border border-border-2 bg-surface px-3 py-2 text-xs font-medium transition hover:border-accent-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copiedTarget === 'endpoint' ? c.copied : c.copy}</button>
              </div>
              <p className="mt-3 rounded-md border border-border-1 bg-surface-2 px-3 py-2.5 text-xs leading-5 text-text-2">{c.oauthExpected}</p>
            </div>
            <div className="min-w-0 border-t border-border-1 pt-4 lg:border-s lg:border-t-0 lg:ps-5 lg:pt-0">
              <p className="text-sm font-semibold">{c.chooseClient}</p>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2" role="group" aria-label={c.chooseClient as string}>
                {(Object.keys(clientGuides) as AiClientKey[]).map((client) => (
                  <button
                    key={client}
                    type="button"
                    aria-pressed={selectedClient === client}
                    onClick={() => setSelectedClient(client)}
                    className={`rounded-md border px-3 py-2 text-start text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border ${selectedClient === client ? 'border-accent bg-accent-tint text-accent' : 'border-border-2 bg-surface text-text-2 hover:bg-hover hover:text-text-1'}`}
                  >
                    {clientGuides[client].label}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-text-3">{selectedGuide.availability}</p>
              <ol className="mt-3 grid gap-2" aria-live="polite">
                {selectedGuide.steps.map((step, index) => (
                  <li key={step} className="flex items-start gap-3 text-sm leading-5 text-text-1">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-accent text-[11px] font-semibold text-text-inverse">{index + 1}</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
              <p className="mt-3 border-t border-border-1 pt-3 text-xs leading-5 text-text-2">{selectedGuide.note}</p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {selectedGuide.docsUrl && <a href={selectedGuide.docsUrl} target="_blank" rel="noreferrer" className="text-xs font-medium text-accent underline-offset-2 hover:underline">{c.officialGuide} ↗</a>}
                <span className="text-xs font-medium text-tone-success-fg">{c.connectedProof}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="min-w-0 max-w-full rounded-lg border border-border-1 bg-surface p-5 shadow-sm">
          <div className="flex items-center justify-between gap-3"><h2 className="text-base font-semibold">{c.connected}</h2><span className="rounded-md bg-surface-2 px-2 py-1 text-xs font-medium text-text-2">{connections.length}</span></div>
          {loading ? <p className="mt-4 text-sm text-text-3">{c.loading}</p> : loadFailed ? <p className="mt-4 text-sm text-tone-critical-fg">{c.loadError}</p> : connections.length === 0 ? <p className="mt-4 text-sm text-text-3">{c.noneConnected}</p> : (
            <div className="mt-4 min-w-0 max-w-full divide-y divide-border-1 border-y border-border-1">
              {connections.map((item) => <div key={item.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"><div className="min-w-0"><p className="break-words text-sm font-medium">{item.clientName}</p><p className="mt-1 text-xs text-text-2">{OAUTH_TRANSITION_COPY[locale].id}: <bdi className="break-all font-mono">{item.id}</bdi></p><p className="mt-1 text-xs text-text-3">{c.connectedOn}: {formatDate(item.createdAt)} · {c.lastUsed}: {formatDate(item.lastUsedAt)}</p><OAuthTransition locale={locale} refreshPolicy={item.refreshPolicy} resourceUrl={resourceUrl} /></div><button type="button" onClick={() => setConfirmDisconnectId(item.id)} className="w-fit rounded-md border border-tone-critical-bd px-3 py-2 text-xs font-medium text-tone-critical-fg transition hover:bg-tone-critical-bg">{c.disconnect}</button></div>)}
            </div>
          )}
        </section>

        <details className="min-w-0 max-w-full rounded-lg border border-border-1 bg-surface shadow-sm">
          <summary className="cursor-pointer list-none px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-border"><span className="text-sm font-semibold">{c.developer}</span><span className="ms-2 text-xs text-text-3">{tokens.filter((token) => tokenState(token) === 'active').length}</span><p className="mt-1 max-w-3xl text-sm font-normal text-text-2">{c.developerBody}</p></summary>
          <div className="grid gap-5 border-t border-border-1 p-5">
            {rawToken && <div className="rounded-md border border-tone-warning-bd bg-tone-warning-bg p-4"><h3 className="text-sm font-semibold">{c.newToken}</h3><p className="mt-1 text-sm text-tone-warning-fg">{c.tokenOnce}</p><div className="mt-3 flex min-w-0 items-center gap-2"><code className="min-w-0 flex-1 overflow-x-auto rounded-md border border-tone-warning-bd bg-surface px-3 py-2 text-xs" dir="ltr">{rawToken}</code><button type="button" onClick={() => void copyValue(rawToken, 'token')} className="rounded-md border border-border-2 bg-surface px-3 py-2 text-xs font-medium">{c.copy}</button></div></div>}
            <div className="grid gap-3 md:grid-cols-[minmax(180px,1fr)_180px_auto] md:items-end">
              <label className="grid gap-1.5 text-sm font-medium">{c.name}<input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder={c.namePlaceholder as string} className="rounded-md border border-border-2 bg-surface px-3 py-2.5 text-sm outline-none focus:border-accent-border focus:ring-2 focus:ring-accent-tint" /></label>
              <label className="grid gap-1.5 text-sm font-medium">{c.expires}<select value={expiresInDays} onChange={(event) => setExpiresInDays(Number(event.target.value))} className="rounded-md border border-border-2 bg-surface px-3 py-2.5 text-sm outline-none focus:border-accent-border">{EXPIRY_OPTIONS.map((value) => <option key={value} value={value}>{value} {c.days}</option>)}</select></label>
              <button type="button" onClick={() => void createToken()} disabled={creating} className="rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-text-inverse transition hover:bg-accent-hover disabled:opacity-50">{creating ? c.creating : c.create}</button>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-[760px] w-full text-start text-sm"><thead className="border-y border-border-1 bg-surface-2 text-xs uppercase text-text-3"><tr><th className="px-3 py-2 font-medium">{c.tokenName}</th><th className="px-3 py-2 font-medium">{c.prefix}</th><th className="whitespace-nowrap px-3 py-2 font-medium">{c.lastUsed}</th><th className="px-3 py-2 font-medium">{c.status}</th><th className="px-3 py-2 text-end font-medium">{c.actions}</th></tr></thead><tbody className="divide-y divide-border-1">{loading ? <tr><td colSpan={5} className="px-3 py-6 text-center text-text-3">{c.loading}</td></tr> : tokens.length === 0 ? <tr><td colSpan={5} className="px-3 py-6 text-center text-text-3">{c.noTokens}</td></tr> : tokens.map((token) => { const state = tokenState(token); return <tr key={token.id}><td className="px-3 py-3 font-medium">{token.name}</td><td className="px-3 py-3 font-mono text-xs text-text-3" dir="ltr">{token.prefix}…</td><td className="whitespace-nowrap px-3 py-3 text-text-3">{formatDate(token.lastUsedAt)}</td><td className="px-3 py-3"><span className="rounded-md bg-surface-2 px-2 py-1 text-xs font-medium text-text-2">{c[state]}</span></td><td className="px-3 py-3"><div className="flex justify-end gap-2">{state === 'active' && <><button type="button" onClick={() => void rotateToken(token.id)} className="rounded-md border border-border-2 px-3 py-1.5 text-xs font-medium hover:border-accent-border">{c.rotate}</button><button type="button" onClick={() => setConfirmRevokeId(token.id)} className="rounded-md border border-tone-critical-bd px-3 py-1.5 text-xs font-medium text-tone-critical-fg hover:bg-tone-critical-bg">{c.revoke}</button></>}</div></td></tr>; })}</tbody></table>
            </div>
          </div>
        </details>
      </div>

      <ConfirmDialog open={confirmDisconnectId !== null} title={c.disconnectTitle as string} body={`${c.disconnectBody} ${OAUTH_TRANSITION_COPY[locale].id}: ${confirmDisconnectId ?? ''}`} confirmLabel={c.disconnect as string} cancelLabel={c.cancel as string} onConfirm={() => { const id = confirmDisconnectId; setConfirmDisconnectId(null); if (id) void disconnect(id); }} onCancel={() => setConfirmDisconnectId(null)} />
      <ConfirmDialog open={confirmRevokeId !== null} title={c.revokeTitle as string} body={c.revokeBody as string} confirmLabel={c.revoke as string} cancelLabel={c.cancel as string} onConfirm={() => { const id = confirmRevokeId; setConfirmRevokeId(null); if (id) void revokeToken(id); }} onCancel={() => setConfirmRevokeId(null)} />
    </main>
  );
}
