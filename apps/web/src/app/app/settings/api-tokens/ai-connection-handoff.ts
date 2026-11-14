import type { Locale } from '@/lib/i18n';

const HANDOFF_PROMPTS: Record<Locale, (resourceUrl: string) => string> = {
  ru: (resourceUrl) => `Помоги мне подключить этот ИИ-клиент к моему аккаунту Toplegen через удалённый MCP.

Адрес MCP: ${resourceUrl}

Сначала определи, в каком именно ИИ-клиенте, приложении и версии ты работаешь. Затем:
1. Проверь, поддерживает ли этот клиент удалённый MCP Streamable HTTP с OAuth.
2. Если ты можешь самостоятельно открыть или изменить настройки интеграций, добавь сервер Toplegen. Иначе проведи меня по точным шагам именно для этого клиента, по одному шагу за раз.
3. Используй OAuth-вход Toplegen. Не предлагай personal API token, Bearer-token, локальную сборку или обход ошибки 401.
4. Когда откроется Toplegen, попроси меня лично войти и подтвердить доступ. Никогда не проси прислать тебе пароль, одноразовый код, cookie или токен.
5. После авторизации проверь, что инструменты Toplegen появились в клиенте, и предложи безопасную проверку только на чтение.
6. Если клиент не поддерживает этот сценарий, назови точное ограничение и объясни, какая версия, роль, тариф или поддерживаемый клиент нужны.

Не выдумывай пункты меню. Используй реальные возможности текущего клиента и его актуальную документацию. Подключение завершено, когда Toplegen появился среди доступных MCP-инструментов и в Toplegen → Настройки → ИИ и API → Подключённые ИИ-клиенты.`,
  en: (resourceUrl) => `Help me connect this AI client to my Toplegen account through remote MCP.

MCP address: ${resourceUrl}

First identify the exact AI client, application, and version you are running in. Then:
1. Check whether this client supports remote Streamable HTTP MCP with OAuth.
2. If you can open or change integration settings yourself, add the Toplegen server. Otherwise guide me through the exact steps for this client, one step at a time.
3. Use Toplegen OAuth sign-in. Do not suggest a personal API token, Bearer token, local build, or a workaround for a 401 response.
4. When Toplegen opens, ask me to sign in and approve access myself. Never ask me to send you a password, one-time code, cookie, or token.
5. After authorization, verify that Toplegen tools are available in the client and suggest a safe read-only check.
6. If the client does not support this flow, name the exact limitation and explain which version, role, plan, or supported client is required.

Do not invent menu paths. Use the actual capabilities of the current client and its current documentation. Setup is complete when Toplegen appears among the available MCP tools and under Toplegen → Settings → AI & API → Connected AI clients.`,
  he: (resourceUrl) => `עזרו לי לחבר את לקוח ה-AI הזה לחשבון Toplegen שלי באמצעות MCP מרוחק.

כתובת MCP: ${resourceUrl}

ראשית, זהו באיזה לקוח AI, יישום וגרסה מדויקים אתם פועלים. לאחר מכן:
1. בדקו אם הלקוח תומך ב-Streamable HTTP MCP מרוחק עם OAuth.
2. אם אתם יכולים לפתוח או לשנות את הגדרות האינטגרציה בעצמכם, הוסיפו את שרת Toplegen. אחרת, הדריכו אותי בשלבים המדויקים ללקוח הזה, שלב אחד בכל פעם.
3. השתמשו בכניסת OAuth של Toplegen. אל תציעו personal API token, Bearer token, בנייה מקומית או עקיפה של תשובת 401.
4. כאשר Toplegen נפתח, בקשו ממני להיכנס ולאשר גישה בעצמי. לעולם אל תבקשו ממני לשלוח סיסמה, קוד חד-פעמי, cookie או token.
5. לאחר האישור, בדקו שכלי Toplegen זמינים והציעו בדיקת קריאה בטוחה.
6. אם הלקוח אינו תומך בתהליך, ציינו את המגבלה המדויקת והסבירו איזו גרסה, הרשאה, תוכנית או לקוח נתמך נדרשים.

אל תמציאו נתיבי תפריט. השתמשו ביכולות האמיתיות של הלקוח ובתיעוד העדכני שלו. החיבור הושלם כאשר Toplegen מופיע בין כלי ה-MCP הזמינים וגם ב-Toplegen → הגדרות → AI ו-API → לקוחות AI מחוברים.`,
};

export function buildAiConnectionHandoff(
  locale: Locale,
  resourceUrl: string,
): string {
  return HANDOFF_PROMPTS[locale](resourceUrl);
}
