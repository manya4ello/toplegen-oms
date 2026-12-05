'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale } from '@/components/providers';
import type { Locale } from '@/lib/i18n';
import {
  modelOptionsWithCurrent,
  resolveAiModelAssignment,
} from './ai-model-catalog';

type TaskClass = 'assistant' | 'structured_extraction' | 'drafting' | 'autonomous_action';
type ProviderKind = 'openai' | 'openai_compatible';
type NetworkPolicy = 'public_only' | 'allow_private';
type AutonomyMode = 'read_only' | 'draft_only' | 'approval_required' | 'autonomous';

interface AiSettings {
  aiEnabled: boolean;
  aiConsentGivenAt: string | null;
}

interface ProviderProfile {
  id: string;
  code: string;
  displayName: string;
  kind: ProviderKind;
  baseUrl: string | null;
  defaultModel: string;
  networkPolicy: NetworkPolicy;
  supportsTools: boolean;
  inputCostPerMillionUsd: number | null;
  outputCostPerMillionUsd: number | null;
  isActive: boolean;
  credentialConfigured: boolean;
  credentialVersion: number;
  configurationVersion: number;
  warning?: string | null;
  affectedEmployeeCount?: number;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
}

interface ProviderRoute {
  id: string;
  taskClass: TaskClass;
  providerProfileId: string;
  providerCode: string;
  providerDisplayName: string;
  model: string;
  updatedAt: string;
}

interface RoleTemplate {
  code: string;
  displayName: string;
  description: string;
  allowedActions: string[];
  requiredPermissions: string[];
  channels: string[];
  defaultAutonomy: AutonomyMode;
  capabilityNeeds: { taskClasses?: TaskClass[]; tools?: boolean; structuredOutput?: boolean };
  evaluationSuite: { code: string; version: string; cases: string[] };
  version: string;
}

interface AiEmployee {
  id: string;
  templateCode: string;
  templateName: string;
  principalUserId: string;
  principalLogin: string;
  displayName: string;
  allowedActions: string[];
  channels: string[];
  autonomyMode: AutonomyMode;
  providerTaskClass: TaskClass;
  requiredEvaluation: boolean;
  evaluationSuiteVersion: string;
  evaluationState: 'not_run' | 'pending' | 'passed' | 'failed' | 'stale';
  configurationVersion: number;
  monthlyBudgetUsd: number | null;
  isActive: boolean;
}

interface MetricsResponse {
  summary: {
    runs: number;
    succeeded: number;
    interventions: number;
    corrected: number;
    averageLatencyMs: number;
    successRate: number;
    correctionRate: number;
    estimatedCostUsd: number;
  };
  items: Array<{
    id: string;
    employeeName: string | null;
    skillId: string;
    autonomyMode: string;
    providerCode: string;
    model: string;
    outcome: string;
    interventionReason: string | null;
    latencyMs: number;
    estimatedCostUsd: number | null;
    corrected: boolean;
    createdAt: string;
  }>;
}

interface EvaluationRun {
  id: string;
  aiEmployeeId: string;
  suite: { code: string; version: string; cases: string[] };
  providerCode: string;
  model: string;
}

const AI_COPY = {
  en: {
    refreshModels: 'Refresh model list', modelsUnavailable: 'Could not load available models. You can enter a model ID.', enterModel: 'Enter another model ID…',
    loading: 'Loading the AI control plane…', orgControl: 'Organization control plane', title: 'AI providers and employees',
    intro: 'Route each class of work to a customer-owned model. AI employees remain separate identities with explicit actions, budgets, evaluation state, and audit evidence.',
    orgAccess: 'Organization access', enabled: 'Enabled', disabled: 'Disabled',
    connections: '1 · Connections', providerRegistry: 'Provider registry', providerDesc: 'Credentials are encrypted and write-only. Compatible endpoints are rechecked against the configured network policy before every use.', addProvider: 'Add provider',
    connected: 'Connected', testFailed: 'Test failed', notTested: 'Not tested', configure: 'Configure', defaultModel: 'Default model', network: 'Network', publicHttps: 'Public HTTPS only', privateAllowed: 'Private network allowed', toolCalls: 'Tool calls', declared: 'Declared', notSupported: 'Not supported', credential: 'Credential', storedSecurely: 'Stored securely', missing: 'Missing', testing: 'Testing…', testConnection: 'Test connection', noProvider: 'No provider is configured. Add one before routing AI work.',
    routing: '2 · Routing', modelsByTask: 'Models by task class', routeDesc: 'Business services keep the same contract while the selected provider and model can change. A change marks affected evaluation state as stale.',
    workforce: '3 · Workforce', boundedEmployees: 'Bounded AI employees', employeeDesc: 'Every enabled role gets a distinct non-login principal. The caller and AI principal are both preserved, and effective permissions are the intersection of their envelopes.', active: 'Active', paused: 'Paused', evaluation: 'Evaluation', runEvaluation: 'Run evaluation', pause: 'Pause', activate: 'Activate', autonomy: 'Autonomy', taskRoute: 'Task route', evaluationGate: 'Evaluation gate', required: 'Required', advisory: 'Advisory', monthlyBudget: 'Monthly budget', notSet: 'Not set', noEmployee: 'No AI employee has been enabled for this installation.',
    createFromTemplate: 'Create from curated template', templateHelp: 'All six templates stay visible even when only selected roles are instantiated for this organization.', roleTemplate: 'Role template', suite: 'Suite', displayName: 'Display name', providerTaskClass: 'Provider task class', assignedModel: 'Assigned model', routeAssignment: 'Selected through the task route', fallbackAssignment: 'Uses the provider default because this task route is not set', unavailableAssignment: 'No active provider is available for this task', monthlyBudgetUsd: 'Monthly budget, USD', optional: 'Optional', requirePassing: 'Require a passing evaluation before autonomous actions', creatingIdentity: 'Creating identity…', createIdentity: 'Create AI identity',
    evaluationInProgress: 'Evaluation in progress', close: 'Close', recordResult: 'Record result', markFailed: 'Mark failed',
    evidence: '4 · Evidence', operationalMetrics: 'Operational metrics', metricsDesc: 'Outcome, intervention, correction, latency, and cost stay attached to the execution principal and exact provider/model.', runs: 'Runs', successRate: 'Success rate', interventions: 'Interventions', avgLatency: 'Avg. latency', estimatedCost: 'Estimated cost', identity: 'Identity', work: 'Work', provider: 'Provider', outcome: 'Outcome', latency: 'Latency', cost: 'Cost', humanAssisted: 'Human assisted', noMetrics: 'No measured AI execution yet.',
    assistant: 'Assistant', assistantDesc: 'Knowledge, summaries, navigation', extraction: 'Structured extraction', extractionDesc: 'RFQ, claim, and evidence parsing', drafting: 'Drafting', draftingDesc: 'Reviewable business drafts', autonomous: 'Autonomous actions', autonomousDesc: 'Policy-gated execution only',
    cancel: 'Cancel', providerType: 'Provider type', providerCode: 'Provider code', apiKey: 'API key', apiKeyKeep: 'API key · leave blank to keep current', storedWriteOnly: 'Stored · write only', enterCredential: 'Enter provider credential', baseUrl: 'Base URL', networkPolicy: 'Network policy', inputCost: 'Input cost / 1M tokens', outputCost: 'Output cost / 1M tokens', providerSupportsTools: 'Provider supports tool calls used by bounded employees', verifying: 'Verifying and saving…', verifySave: 'Verify and save', providerSaveHelp: 'Saving performs a bounded connectivity test before replacing any working credential.', privateWarning: 'Private and loopback endpoints are allowed. Cloud metadata, link-local, multicast, and reserved ranges remain blocked.', allowPrivate: 'Allow private/local network', selectProvider: 'Select provider', model: 'Model', customModelId: 'Model ID', customModelHelp: 'Compatible endpoints use their own model IDs. Enter the exact ID exposed by that endpoint.', saving: 'Saving…', saveRoute: 'Save route',
    readOnly: 'Read only', draftOnly: 'Draft only', approvalRequired: 'Approval required', autonomousMode: 'Autonomous', succeeded: 'Succeeded', blocked: 'Blocked', needsClarification: 'Needs clarification', evaluationNotRun: 'Not run', evaluationPassed: 'Passed', evaluationFailed: 'Failed', evaluationStale: 'Stale', evaluationPending: 'Pending',
  },
  ru: {
    refreshModels: 'Обновить список моделей', modelsUnavailable: 'Не удалось загрузить модели. Можно ввести ID вручную.', enterModel: 'Ввести другой ID модели…',
    loading: 'Загрузка панели управления AI…', orgControl: 'Управление организацией', title: 'AI-провайдеры и сотрудники',
    intro: 'Назначайте собственную модель для каждого класса задач. AI-сотрудники остаются отдельными личностями с явными действиями, бюджетами, оценкой и аудитом.',
    orgAccess: 'Доступ организации', enabled: 'Включён', disabled: 'Выключен',
    connections: '1 · Подключения', providerRegistry: 'Реестр провайдеров', providerDesc: 'Ключи зашифрованы и доступны только для записи. Перед каждым использованием совместимый endpoint снова проверяется по сетевой политике.', addProvider: 'Добавить провайдера',
    connected: 'Подключён', testFailed: 'Тест не пройден', notTested: 'Не проверен', configure: 'Настроить', defaultModel: 'Модель по умолчанию', network: 'Сеть', publicHttps: 'Только публичный HTTPS', privateAllowed: 'Разрешена частная сеть', toolCalls: 'Инструменты', declared: 'Поддерживаются', notSupported: 'Не поддерживаются', credential: 'Ключ', storedSecurely: 'Хранится безопасно', missing: 'Не задан', testing: 'Проверяем…', testConnection: 'Проверить подключение', noProvider: 'Провайдер не настроен. Добавьте его до маршрутизации AI-задач.',
    routing: '2 · Маршрутизация', modelsByTask: 'Модели по классам задач', routeDesc: 'Бизнес-сервисы сохраняют один контракт при смене провайдера и модели. Изменение помечает связанную оценку устаревшей.',
    workforce: '3 · Сотрудники', boundedEmployees: 'Ограниченные AI-сотрудники', employeeDesc: 'Каждая включённая роль получает отдельную личность без входа в систему. Сохраняются инициатор и AI, а действуют только пересекающиеся полномочия.', active: 'Активен', paused: 'Приостановлен', evaluation: 'Оценка', runEvaluation: 'Запустить оценку', pause: 'Приостановить', activate: 'Активировать', autonomy: 'Автономность', taskRoute: 'Класс задач', evaluationGate: 'Требование оценки', required: 'Обязательна', advisory: 'Рекомендована', monthlyBudget: 'Месячный бюджет', notSet: 'Не задан', noEmployee: 'В этой установке ещё не включён ни один AI-сотрудник.',
    createFromTemplate: 'Создать из шаблона', templateHelp: 'Все шесть шаблонов видны, даже если для этой организации включены только выбранные роли.', roleTemplate: 'Шаблон роли', suite: 'Набор проверки', displayName: 'Отображаемое имя', providerTaskClass: 'Класс задач провайдера', assignedModel: 'Назначенная модель', routeAssignment: 'Выбрана маршрутом этого класса задач', fallbackAssignment: 'Используется модель провайдера по умолчанию: маршрут класса не задан', unavailableAssignment: 'Для этого класса задач нет активного провайдера', monthlyBudgetUsd: 'Месячный бюджет, USD', optional: 'Необязательно', requirePassing: 'Требовать успешную оценку перед автономными действиями', creatingIdentity: 'Создаём личность…', createIdentity: 'Создать AI-личность',
    evaluationInProgress: 'Оценка выполняется', close: 'Закрыть', recordResult: 'Записать результат', markFailed: 'Отметить неуспех',
    evidence: '4 · Доказательства', operationalMetrics: 'Операционные метрики', metricsDesc: 'Результат, вмешательство, исправление, задержка и стоимость связаны с исполнителем и точной парой провайдер/модель.', runs: 'Запуски', successRate: 'Успешность', interventions: 'Вмешательства', avgLatency: 'Средняя задержка', estimatedCost: 'Расчётная стоимость', identity: 'Исполнитель', work: 'Работа', provider: 'Провайдер', outcome: 'Результат', latency: 'Задержка', cost: 'Стоимость', humanAssisted: 'С участием человека', noMetrics: 'Измеренных AI-запусков пока нет.',
    assistant: 'Помощник', assistantDesc: 'Знания, сводки, навигация', extraction: 'Структурирование', extractionDesc: 'Разбор RFQ, рекламаций и доказательств', drafting: 'Черновики', draftingDesc: 'Проверяемые рабочие черновики', autonomous: 'Автономные действия', autonomousDesc: 'Только выполнение в рамках политик',
    cancel: 'Отмена', providerType: 'Тип провайдера', providerCode: 'Код провайдера', apiKey: 'API-ключ', apiKeyKeep: 'API-ключ · оставьте пустым, чтобы сохранить текущий', storedWriteOnly: 'Сохранён · только запись', enterCredential: 'Введите ключ провайдера', baseUrl: 'Базовый URL', networkPolicy: 'Сетевая политика', inputCost: 'Стоимость входа / 1 млн токенов', outputCost: 'Стоимость выхода / 1 млн токенов', providerSupportsTools: 'Провайдер поддерживает инструменты ограниченных сотрудников', verifying: 'Проверяем и сохраняем…', verifySave: 'Проверить и сохранить', providerSaveHelp: 'Перед заменой рабочего ключа выполняется ограниченная проверка подключения.', privateWarning: 'Разрешены частные и loopback-адреса. Метаданные облака, link-local, multicast и зарезервированные диапазоны остаются заблокированы.', allowPrivate: 'Разрешить частную/локальную сеть', selectProvider: 'Выберите провайдера', model: 'Модель', customModelId: 'ID модели', customModelHelp: 'Совместимые endpoints используют собственные ID моделей. Укажите точный ID, который предоставляет этот endpoint.', saving: 'Сохраняем…', saveRoute: 'Сохранить маршрут',
    readOnly: 'Только чтение', draftOnly: 'Только черновики', approvalRequired: 'Требуется согласование', autonomousMode: 'Автономно', succeeded: 'Успешно', blocked: 'Заблокировано', needsClarification: 'Нужно уточнение', evaluationNotRun: 'Не запускалась', evaluationPassed: 'Пройдена', evaluationFailed: 'Не пройдена', evaluationStale: 'Устарела', evaluationPending: 'Выполняется',
  },
  he: {
    refreshModels: 'רענון רשימת המודלים', modelsUnavailable: 'רשימת המודלים לא נטענה. אפשר להזין מזהה מודל ידנית.', enterModel: 'הזנת מזהה מודל אחר…',
    loading: 'טוען את לוח הבקרה של AI…', orgControl: 'בקרת הארגון', title: 'ספקי AI ועובדי AI',
    intro: 'נתבו כל סוג עבודה למודל שבבעלות הלקוח. עובדי AI נשארים זהויות נפרדות עם פעולות, תקציבים, מצב הערכה וראיות ביקורת מפורשות.',
    orgAccess: 'גישת הארגון', enabled: 'מופעל', disabled: 'מושבת',
    connections: '1 · חיבורים', providerRegistry: 'מרשם ספקים', providerDesc: 'האישורים מוצפנים וזמינים לכתיבה בלבד. נקודות קצה תואמות נבדקות מחדש מול מדיניות הרשת לפני כל שימוש.', addProvider: 'הוספת ספק',
    connected: 'מחובר', testFailed: 'הבדיקה נכשלה', notTested: 'טרם נבדק', configure: 'הגדרה', defaultModel: 'מודל ברירת מחדל', network: 'רשת', publicHttps: 'HTTPS ציבורי בלבד', privateAllowed: 'רשת פרטית מותרת', toolCalls: 'קריאות כלים', declared: 'נתמך', notSupported: 'לא נתמך', credential: 'אישור', storedSecurely: 'שמור באופן מאובטח', missing: 'חסר', testing: 'בודק…', testConnection: 'בדיקת חיבור', noProvider: 'לא הוגדר ספק. הוסיפו ספק לפני ניתוב עבודת AI.',
    routing: '2 · ניתוב', modelsByTask: 'מודלים לפי סוג משימה', routeDesc: 'השירותים העסקיים שומרים על אותו חוזה בעת החלפת ספק או מודל. שינוי מסמן את ההערכה המושפעת כמיושנת.',
    workforce: '3 · כוח עבודה', boundedEmployees: 'עובדי AI מוגבלים', employeeDesc: 'כל תפקיד מופעל מקבל זהות נפרדת ללא כניסה. היוזם וזהות ה-AI נשמרים, וההרשאות האפקטיביות הן החיתוך ביניהם.', active: 'פעיל', paused: 'מושהה', evaluation: 'הערכה', runEvaluation: 'הפעלת הערכה', pause: 'השהיה', activate: 'הפעלה', autonomy: 'עצמאות', taskRoute: 'נתיב משימה', evaluationGate: 'שער הערכה', required: 'חובה', advisory: 'המלצה', monthlyBudget: 'תקציב חודשי', notSet: 'לא הוגדר', noEmployee: 'לא הופעל עובד AI בהתקנה זו.',
    createFromTemplate: 'יצירה מתבנית מאושרת', templateHelp: 'כל שש התבניות נשארות גלויות גם כאשר רק תפקידים נבחרים מופעלים עבור ארגון זה.', roleTemplate: 'תבנית תפקיד', suite: 'ערכת בדיקה', displayName: 'שם תצוגה', providerTaskClass: 'סוג משימה לספק', assignedModel: 'מודל משויך', routeAssignment: 'נבחר דרך נתיב סוג המשימה', fallbackAssignment: 'משתמש במודל ברירת המחדל של הספק כי הנתיב לא הוגדר', unavailableAssignment: 'אין ספק פעיל זמין לסוג משימה זה', monthlyBudgetUsd: 'תקציב חודשי, USD', optional: 'אופציונלי', requirePassing: 'לדרוש הערכה מוצלחת לפני פעולות עצמאיות', creatingIdentity: 'יוצר זהות…', createIdentity: 'יצירת זהות AI',
    evaluationInProgress: 'הערכה מתבצעת', close: 'סגירה', recordResult: 'שמירת תוצאה', markFailed: 'סימון ככישלון',
    evidence: '4 · ראיות', operationalMetrics: 'מדדים תפעוליים', metricsDesc: 'תוצאה, התערבות, תיקון, זמן ועלות נשמרים עם זהות המבצע ועם הספק והמודל המדויקים.', runs: 'הרצות', successRate: 'שיעור הצלחה', interventions: 'התערבויות', avgLatency: 'זמן ממוצע', estimatedCost: 'עלות משוערת', identity: 'זהות', work: 'עבודה', provider: 'ספק', outcome: 'תוצאה', latency: 'זמן', cost: 'עלות', humanAssisted: 'בסיוע אדם', noMetrics: 'עדיין אין הרצות AI מדודות.',
    assistant: 'עוזר', assistantDesc: 'ידע, סיכומים וניווט', extraction: 'חילוץ מובנה', extractionDesc: 'ניתוח RFQ, תביעות וראיות', drafting: 'טיוטות', draftingDesc: 'טיוטות עסקיות לבדיקה', autonomous: 'פעולות עצמאיות', autonomousDesc: 'ביצוע רק תחת מדיניות',
    cancel: 'ביטול', providerType: 'סוג ספק', providerCode: 'קוד ספק', apiKey: 'מפתח API', apiKeyKeep: 'מפתח API · השאירו ריק כדי לשמור את הקיים', storedWriteOnly: 'שמור · כתיבה בלבד', enterCredential: 'הזינו אישור ספק', baseUrl: 'כתובת בסיס', networkPolicy: 'מדיניות רשת', inputCost: 'עלות קלט / מיליון טוקנים', outputCost: 'עלות פלט / מיליון טוקנים', providerSupportsTools: 'הספק תומך בקריאות כלים לעובדים מוגבלים', verifying: 'בודק ושומר…', verifySave: 'בדיקה ושמירה', providerSaveHelp: 'לפני החלפת אישור עובד מתבצעת בדיקת חיבור מוגבלת.', privateWarning: 'כתובות פרטיות ו-loopback מותרות. מטא-דאטה של ענן, link-local, multicast וטווחים שמורים נשארים חסומים.', allowPrivate: 'לאפשר רשת פרטית/מקומית', selectProvider: 'בחירת ספק', model: 'מודל', customModelId: 'מזהה מודל', customModelHelp: 'נקודות קצה תואמות משתמשות במזהי מודל משלהן. הזינו את המזהה המדויק שהנקודה מפרסמת.', saving: 'שומר…', saveRoute: 'שמירת נתיב',
    readOnly: 'קריאה בלבד', draftOnly: 'טיוטות בלבד', approvalRequired: 'נדרש אישור', autonomousMode: 'עצמאי', succeeded: 'הצליח', blocked: 'נחסם', needsClarification: 'נדרשת הבהרה', evaluationNotRun: 'טרם הופעלה', evaluationPassed: 'עברה', evaluationFailed: 'נכשלה', evaluationStale: 'מיושנת', evaluationPending: 'מתבצעת',
  },
} as const;

type AiCopy = { [K in keyof typeof AI_COPY.en]: string };

function taskClasses(copy: AiCopy): Array<{ value: TaskClass; label: string; description: string }> {
  return [
    { value: 'assistant', label: copy.assistant, description: copy.assistantDesc },
    { value: 'structured_extraction', label: copy.extraction, description: copy.extractionDesc },
    { value: 'drafting', label: copy.drafting, description: copy.draftingDesc },
    { value: 'autonomous_action', label: copy.autonomous, description: copy.autonomousDesc },
  ];
}

function localizedValue(value: string, copy: AiCopy): string {
  const labels: Record<string, string> = {
    read_only: copy.readOnly, draft_only: copy.draftOnly, approval_required: copy.approvalRequired,
    autonomous: copy.autonomousMode, not_run: copy.evaluationNotRun, passed: copy.evaluationPassed,
    failed: copy.evaluationFailed, stale: copy.evaluationStale, pending: copy.evaluationPending, succeeded: copy.succeeded,
    blocked: copy.blocked, needs_clarification: copy.needsClarification,
    assistant: copy.assistant, structured_extraction: copy.extraction,
    drafting: copy.drafting, autonomous_action: copy.autonomous,
  };
  return labels[value] ?? value.replaceAll('_', ' ');
}

const CURATED_TEMPLATE_COPY: Record<Locale, Record<string, { name: string; description: string }>> = {
  en: {},
  ru: {
    rfq_specialist: { name: 'Специалист по RFQ', description: 'Преобразует входящий спрос в контролируемые RFQ и черновики предложений.' },
    procurement_coordinator: { name: 'Координатор закупок', description: 'Координирует подготовку запросов поставщикам и последующие действия.' },
    logistics_assistant: { name: 'Помощник по логистике', description: 'Готовит сводки по отгрузкам и регулярные сообщения о статусе.' },
    secretary: { name: 'Секретарь', description: 'Готовит ежедневные сводки, внутренние заметки и контролируемую переписку.' },
    support_coordinator: { name: 'Координатор поддержки', description: 'Классифицирует рекламации и готовит ограниченные ответы поддержки.' },
    receivables_controller: { name: 'Контролёр дебиторской задолженности', description: 'Контролирует дебиторскую задолженность и готовит последующие действия.' },
  },
  he: {
    rfq_specialist: { name: 'מומחה RFQ', description: 'הופך ביקוש נכנס ל-RFQ ולטיוטות הצעה מבוקרות.' },
    procurement_coordinator: { name: 'מתאם רכש', description: 'מתאם הכנת פניות לספקים והמשך טיפול.' },
    logistics_assistant: { name: 'עוזר לוגיסטיקה', description: 'מסכם משלוחים ומכין הודעות מצב שגרתיות.' },
    secretary: { name: 'מזכיר', description: 'מכין סיכומי עבודה יומיים, הערות פנימיות והתכתבות מבוקרת.' },
    support_coordinator: { name: 'מתאם תמיכה', description: 'מסווג תביעות ומכין טיוטות תמיכה מוגבלות.' },
    receivables_controller: { name: 'בקר חייבים', description: 'מנטר חייבים ומכין פעולות מעקב מבוקרות.' },
  },
};

function templateText(template: RoleTemplate, locale: Locale) {
  return CURATED_TEMPLATE_COPY[locale][template.code] ?? {
    name: template.displayName,
    description: template.description,
  };
}

function tr(locale: Locale, en: string, ru: string, he: string): string {
  return locale === 'ru' ? ru : locale === 'he' ? he : en;
}

const EMPTY_METRICS: MetricsResponse = {
  summary: { runs: 0, succeeded: 0, interventions: 0, corrected: 0, averageLatencyMs: 0, successRate: 0, correctionRate: 0, estimatedCostUsd: 0 },
  items: [],
};

const CONTROL_INPUT = 'w-full rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition focus:border-accent focus:ring-2 focus:ring-accent-border disabled:cursor-not-allowed disabled:opacity-50';
const CONTROL_SELECT = `${CONTROL_INPUT} cursor-pointer`;

function apiError(data: unknown, fallback: string): string {
  if (data && typeof data === 'object' && 'message' in data && typeof data.message === 'string') return data.message;
  return fallback;
}

async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(apiError(data, fallback));
  return data as T;
}

function StatusPill({ tone, children }: { tone: 'neutral' | 'good' | 'warning' | 'bad'; children: React.ReactNode }) {
  const toneClass = {
    neutral: 'border-border-1 bg-surface-2 text-text-2',
    good: 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg',
    warning: 'border-tone-warning-bd bg-tone-warning-bg text-tone-warning-fg',
    bad: 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg',
  }[tone];
  return <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${toneClass}`}>{children}</span>;
}

function SectionHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return (
    <div className="max-w-3xl">
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-text-3">{eyebrow}</p>
      <h2 className="mt-1 text-xl font-semibold tracking-tight text-text-1">{title}</h2>
      <p className="mt-1 text-sm leading-6 text-text-2">{description}</p>
    </div>
  );
}

export function AiSettingsManager() {
  const { locale } = useLocale();
  const copy = AI_COPY[locale] as AiCopy;
  const tasks = useMemo(() => taskClasses(copy), [copy]);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [modelCatalogs, setModelCatalogs] = useState<Record<string, string[] | null>>({});
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [routes, setRoutes] = useState<ProviderRoute[]>([]);
  const [templates, setTemplates] = useState<RoleTemplate[]>([]);
  const [employees, setEmployees] = useState<AiEmployee[]>([]);
  const [metrics, setMetrics] = useState<MetricsResponse>(EMPTY_METRICS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showProviderForm, setShowProviderForm] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ProviderProfile | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('rfq_specialist');
  const [employeeName, setEmployeeName] = useState('');
  const [employeeAutonomy, setEmployeeAutonomy] = useState<AutonomyMode>('draft_only');
  const [employeeTaskClass, setEmployeeTaskClass] = useState<TaskClass>('structured_extraction');
  const [employeeNeedsEvaluation, setEmployeeNeedsEvaluation] = useState(false);
  const [employeeBudget, setEmployeeBudget] = useState('');
  const [evaluationRun, setEvaluationRun] = useState<EvaluationRun | null>(null);
  const [evaluationResults, setEvaluationResults] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsData, providerData, templateData, employeeData, metricData] = await Promise.all([
        fetch('/api/proxy/settings/ai', { credentials: 'include' }).then((res) => readJson<AiSettings>(res, copy.loading)),
        fetch('/api/proxy/ai/admin/providers', { credentials: 'include' }).then((res) => readJson<{ providers: ProviderProfile[]; routes: ProviderRoute[] }>(res, copy.loading)),
        fetch('/api/proxy/ai/admin/templates', { credentials: 'include' }).then((res) => readJson<RoleTemplate[]>(res, copy.loading)),
        fetch('/api/proxy/ai/admin/employees', { credentials: 'include' }).then((res) => readJson<AiEmployee[]>(res, copy.loading)),
        fetch('/api/proxy/ai/admin/metrics?limit=50', { credentials: 'include' }).then((res) => readJson<MetricsResponse>(res, copy.loading)),
      ]);
      setSettings(settingsData);
      setProviders(providerData.providers);
      setRoutes(providerData.routes);
      setTemplates(templateData);
      setEmployees(employeeData);
      setMetrics(metricData);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : copy.loading);
    } finally {
      setLoading(false);
    }
  }, [copy]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    setModelCatalogs({});
    for (const provider of providers.filter(p => p.kind === 'openai' && p.isActive && p.credentialConfigured)) {
      void (async () => {
        let models: string[] | null = null;
        try {
          const response = await fetch(`/api/proxy/ai/admin/providers/${encodeURIComponent(provider.id)}/models`, {
            credentials: 'include', cache: 'no-store', signal: controller.signal,
          });
          if (response.ok) {
            const payload = await response.json();
            if (Array.isArray(payload?.models) && payload.models.every((id: unknown) => typeof id === 'string')) {
              models = payload.models;
            }
          }
        } catch {
          // Manual entry remains available if the provider cannot list models.
        }
        if (!controller.signal.aborted) setModelCatalogs(current => ({ ...current, [provider.id]: models }));
      })();
    }
    return () => controller.abort();
  }, [providers, catalogRevision]);

  const selectedTemplateData = useMemo(
    () => templates.find((template) => template.code === selectedTemplate) ?? templates[0] ?? null,
    [selectedTemplate, templates],
  );
  const selectedEmployeeAssignment = useMemo(
    () => resolveAiModelAssignment(employeeTaskClass, providers, routes),
    [employeeTaskClass, providers, routes],
  );

  useEffect(() => {
    if (!selectedTemplateData) return;
    setEmployeeAutonomy(selectedTemplateData.defaultAutonomy);
    setEmployeeTaskClass(selectedTemplateData.capabilityNeeds.taskClasses?.[0] ?? 'assistant');
    setEmployeeName(templateText(selectedTemplateData, locale).name);
  }, [locale, selectedTemplateData]);

  async function toggleAi() {
    if (!settings || busy) return;
    setBusy('toggle');
    setError(null);
    try {
      const updated = await fetch('/api/proxy/settings/ai', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ aiEnabled: !settings.aiEnabled }),
      }).then((res) => readJson<AiSettings>(res, tr(locale, 'Failed to update AI status', 'Не удалось изменить статус AI', 'לא ניתן לעדכן את מצב ה-AI')));
      setSettings(updated);
      setNotice(updated.aiEnabled
        ? tr(locale, 'AI access is enabled. Provider and employee policies still apply.', 'Доступ к AI включён. Политики провайдеров и сотрудников продолжают действовать.', 'גישת AI הופעלה. מדיניות הספקים והעובדים עדיין חלה.')
        : tr(locale, 'AI access is disabled for the organization.', 'Доступ к AI для организации выключен.', 'גישת AI הושבתה עבור הארגון.'));
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'Failed to update AI status', 'Не удалось изменить статус AI', 'לא ניתן לעדכן את מצב ה-AI'));
    } finally {
      setBusy(null);
    }
  }

  async function saveProvider(payload: Record<string, unknown>) {
    setBusy('provider-save');
    setError(null);
    setNotice(null);
    try {
      const saved = await fetch('/api/proxy/ai/admin/providers', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      }).then((res) => readJson<ProviderProfile>(res, tr(locale, 'Provider could not be saved', 'Не удалось сохранить провайдера', 'לא ניתן לשמור את הספק')));
      setShowProviderForm(false);
      setEditingProvider(null);
      setNotice(saved.affectedEmployeeCount
        ? tr(locale, `${saved.affectedEmployeeCount} AI employee configuration(s) require re-evaluation.`, `${saved.affectedEmployeeCount} конфигурациям AI-сотрудников требуется повторная оценка.`, `${saved.affectedEmployeeCount} תצורות של עובדי AI דורשות הערכה מחדש.`)
        : tr(locale, 'Provider credentials were verified and saved. Secret values remain hidden.', 'Ключ провайдера проверен и сохранён. Секретные значения остаются скрыты.', 'אישור הספק נבדק ונשמר. הערכים הסודיים נשארים מוסתרים.'));
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'Provider could not be saved', 'Не удалось сохранить провайдера', 'לא ניתן לשמור את הספק'));
    } finally {
      setBusy(null);
    }
  }

  async function testProvider(provider: ProviderProfile) {
    setBusy(`test-${provider.id}`);
    setError(null);
    try {
      await fetch(`/api/proxy/ai/admin/providers/${encodeURIComponent(provider.id)}/test`, {
        method: 'POST',
        credentials: 'include',
      }).then((res) => readJson<{ message: string }>(res, tr(locale, 'Provider test failed', 'Проверка провайдера не пройдена', 'בדיקת הספק נכשלה')));
      setNotice(`${copy.connected}: ${provider.displayName}`);
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'Provider test failed', 'Проверка провайдера не пройдена', 'בדיקת הספק נכשלה'));
    } finally {
      setBusy(null);
    }
  }

  async function saveRoute(taskClass: TaskClass, providerProfileId: string, model: string) {
    setBusy(`route-${taskClass}`);
    setError(null);
    try {
      const result = await fetch(`/api/proxy/ai/admin/routes/${taskClass}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ providerProfileId, model }),
      }).then((res) => readJson<{ warning: string | null; affectedEmployees?: unknown[] }>(res, tr(locale, 'Model route could not be saved', 'Не удалось сохранить маршрут модели', 'לא ניתן לשמור את נתיב המודל')));
      setNotice(result.affectedEmployees?.length
        ? tr(locale, `${result.affectedEmployees.length} AI employee configuration(s) require re-evaluation.`, `${result.affectedEmployees.length} конфигурациям AI-сотрудников требуется повторная оценка.`, `${result.affectedEmployees.length} תצורות של עובדי AI דורשות הערכה מחדש.`)
        : tr(locale, 'Task route saved.', 'Маршрут задач сохранён.', 'נתיב המשימה נשמר.'));
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'Model route could not be saved', 'Не удалось сохранить маршрут модели', 'לא ניתן לשמור את נתיב המודל'));
    } finally {
      setBusy(null);
    }
  }

  async function createEmployee() {
    if (!selectedTemplateData) return;
    setBusy('employee-create');
    setError(null);
    try {
      const budget = employeeBudget.trim() ? Number(employeeBudget) : null;
      await fetch('/api/proxy/ai/admin/employees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          templateCode: selectedTemplateData.code,
          displayName: employeeName.trim() || selectedTemplateData.displayName,
          autonomyMode: employeeAutonomy,
          providerTaskClass: employeeTaskClass,
          requiredEvaluation: employeeNeedsEvaluation,
          monthlyBudgetUsd: budget,
        }),
      }).then((res) => readJson<AiEmployee>(res, tr(locale, 'AI employee could not be created', 'Не удалось создать AI-сотрудника', 'לא ניתן ליצור עובד AI')));
      setNotice(tr(locale, 'A distinct AI identity was created with the selected permission and evaluation envelope.', 'Создана отдельная AI-личность с выбранными границами полномочий и оценки.', 'נוצרה זהות AI נפרדת עם מעטפת ההרשאות וההערכה שנבחרה.'));
      setEmployeeBudget('');
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'AI employee could not be created', 'Не удалось создать AI-сотрудника', 'לא ניתן ליצור עובד AI'));
    } finally {
      setBusy(null);
    }
  }

  async function toggleEmployee(employee: AiEmployee) {
    setBusy(`employee-${employee.id}`);
    setError(null);
    try {
      await fetch(`/api/proxy/ai/admin/employees/${encodeURIComponent(employee.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ isActive: !employee.isActive }),
      }).then((res) => readJson<AiEmployee>(res, tr(locale, 'AI employee could not be updated', 'Не удалось обновить AI-сотрудника', 'לא ניתן לעדכן את עובד ה-AI')));
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'AI employee could not be updated', 'Не удалось обновить AI-сотрудника', 'לא ניתן לעדכן את עובד ה-AI'));
    } finally {
      setBusy(null);
    }
  }

  async function startEvaluation(employee: AiEmployee) {
    setBusy(`evaluation-${employee.id}`);
    setError(null);
    try {
      const run = await fetch(`/api/proxy/ai/admin/employees/${encodeURIComponent(employee.id)}/evaluations`, {
        method: 'POST',
        credentials: 'include',
      }).then((res) => readJson<EvaluationRun>(res, tr(locale, 'Evaluation could not be started', 'Не удалось запустить оценку', 'לא ניתן להתחיל את ההערכה')));
      setEvaluationRun(run);
      setEvaluationResults(Object.fromEntries(run.suite.cases.map((caseId) => [caseId, false])));
      setNotice(tr(locale, `Evaluation ${run.suite.code} ${run.suite.version} opened for ${run.providerCode}/${run.model}.`, `Оценка ${run.suite.code} ${run.suite.version} открыта для ${run.providerCode}/${run.model}.`, `הערכה ${run.suite.code} ${run.suite.version} נפתחה עבור ${run.providerCode}/${run.model}.`));
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'Evaluation could not be started', 'Не удалось запустить оценку', 'לא ניתן להתחיל את ההערכה'));
    } finally {
      setBusy(null);
    }
  }

  async function completeEvaluation(passed: boolean) {
    if (!evaluationRun) return;
    setBusy(`evaluation-complete-${evaluationRun.id}`);
    setError(null);
    try {
      const caseResults = evaluationRun.suite.cases.map((caseId) => ({ caseId, passed: evaluationResults[caseId] ?? false }));
      const score = caseResults.length ? caseResults.filter((item) => item.passed).length / caseResults.length : 0;
      await fetch(`/api/proxy/ai/admin/evaluations/${encodeURIComponent(evaluationRun.id)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ passed: passed && caseResults.every((item) => item.passed), score, caseResults }),
      }).then((res) => readJson(res, tr(locale, 'Evaluation could not be completed', 'Не удалось завершить оценку', 'לא ניתן להשלים את ההערכה')));
      setEvaluationRun(null);
      setNotice(tr(locale, 'Evaluation result recorded. Policy gates now use this exact suite and provider version.', 'Результат оценки записан. Политики используют точную версию набора и провайдера.', 'תוצאת ההערכה נשמרה. שערי המדיניות משתמשים כעת בגרסת הערכה וספק מדויקת.'));
      await load();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : tr(locale, 'Evaluation could not be completed', 'Не удалось завершить оценку', 'לא ניתן להשלים את ההערכה'));
    } finally {
      setBusy(null);
    }
  }

  if (loading && !settings) {
    return <div className="mx-auto max-w-6xl p-6 text-sm text-text-3">{copy.loading}</div>;
  }

  return (
    <main className="mx-auto max-w-6xl space-y-10 p-6 pb-20">
      <header className="flex flex-col gap-5 border-b border-border-1 pb-7 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-text-3">{copy.orgControl}</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-text-1">{copy.title}</h1>
          <p className="mt-2 text-sm leading-6 text-text-2">
            {copy.intro}
          </p>
        </div>
        <div className="flex items-center gap-3 rounded-card border border-border-1 bg-surface-2 p-3">
          <div>
            <p className="text-xs font-medium text-text-3">{copy.orgAccess}</p>
            <p className="text-sm font-semibold text-text-1">{settings?.aiEnabled ? copy.enabled : copy.disabled}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-label={copy.orgAccess}
            aria-checked={settings?.aiEnabled ?? false}
            disabled={busy === 'toggle'}
            onClick={() => void toggleAi()}
            className={`relative h-7 w-12 rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-50 ${settings?.aiEnabled ? 'border-accent bg-accent' : 'border-border-2 bg-surface-2'}`}
          >
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow-sm transition-transform ${settings?.aiEnabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
          </button>
        </div>
      </header>

      {(error || notice) && (
        <div role={error ? 'alert' : 'status'} className={`rounded-card border px-4 py-3 text-sm ${error ? 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg' : 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg'}`}>
          {error ?? notice}
        </div>
      )}

      <section className="space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <SectionHeading eyebrow={copy.connections} title={copy.providerRegistry} description={copy.providerDesc} />
          <button
            type="button"
            onClick={() => { setEditingProvider(null); setShowProviderForm(true); }}
            className="shrink-0 rounded-input bg-accent px-4 py-2 text-sm font-semibold text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          >
            {copy.addProvider}
          </button>
        </div>

        {showProviderForm && (
          <ProviderForm
            key={editingProvider?.id ?? 'new'}
            provider={editingProvider}
            available={editingProvider ? modelCatalogs[editingProvider.id] : undefined}
            saving={busy === 'provider-save'}
            onCancel={() => { setShowProviderForm(false); setEditingProvider(null); }}
            onSave={saveProvider}
            copy={copy}
          />
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          {providers.map((provider) => (
            <article key={provider.id} className="rounded-card border border-border-1 bg-surface p-5 shadow-sm">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-text-1">{provider.displayName}</h3>
                    <StatusPill tone={provider.lastTestOk === true ? 'good' : provider.lastTestOk === false ? 'bad' : 'neutral'}>
                      {provider.lastTestOk === true ? copy.connected : provider.lastTestOk === false ? copy.testFailed : copy.notTested}
                    </StatusPill>
                  </div>
                  <p className="mt-1 text-xs text-text-3">{provider.kind === 'openai' ? 'OpenAI' : provider.baseUrl} · credential v{provider.credentialVersion}</p>
                </div>
                <button
                  type="button"
                  onClick={() => { setEditingProvider(provider); setShowProviderForm(true); }}
                  className="rounded-input border border-border-1 px-3 py-1.5 text-xs font-medium text-text-2 transition hover:border-border-2 hover:text-text-1"
                >
                  {copy.configure}
                </button>
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs text-text-3">{copy.defaultModel}</dt><dd className="mt-0.5 font-medium text-text-1">{provider.defaultModel}</dd></div>
                <div><dt className="text-xs text-text-3">{copy.network}</dt><dd className="mt-0.5 font-medium text-text-1">{provider.networkPolicy === 'public_only' ? copy.publicHttps : copy.privateAllowed}</dd></div>
                <div><dt className="text-xs text-text-3">{copy.toolCalls}</dt><dd className="mt-0.5 font-medium text-text-1">{provider.supportsTools ? copy.declared : copy.notSupported}</dd></div>
                <div><dt className="text-xs text-text-3">{copy.credential}</dt><dd className="mt-0.5 font-medium text-text-1">{provider.credentialConfigured ? copy.storedSecurely : copy.missing}</dd></div>
              </dl>
              <button
                type="button"
                disabled={busy === `test-${provider.id}` || !provider.credentialConfigured}
                onClick={() => void testProvider(provider)}
                className="mt-5 rounded-input border border-border-1 px-3 py-2 text-xs font-semibold text-text-2 transition hover:border-border-2 hover:text-text-1 disabled:opacity-50"
              >
                {busy === `test-${provider.id}` ? copy.testing : copy.testConnection}
              </button>
              {provider.kind === 'openai' && provider.isActive && provider.credentialConfigured && (
                <>
                  <button type="button" className="ms-3 text-xs font-semibold text-accent" onClick={() => setCatalogRevision(n => n + 1)}>
                    {copy.refreshModels}
                  </button>
                  {modelCatalogs[provider.id] === null && <p role="status" className="mt-2 text-xs text-text-2">{copy.modelsUnavailable}</p>}
                </>
              )}
            </article>
          ))}
          {providers.length === 0 && (
            <div className="rounded-card border border-dashed border-border-2 p-8 text-center text-sm text-text-3 lg:col-span-2">{copy.noProvider}</div>
          )}
        </div>
      </section>

      <section className="space-y-5">
        <SectionHeading eyebrow={copy.routing} title={copy.modelsByTask} description={copy.routeDesc} />
        <div className="divide-y divide-border-1 overflow-hidden rounded-card border border-border-1 bg-surface">
          {tasks.map((task) => (
            <RouteEditor
              key={[
                task.value,
                routes.find((route) => route.taskClass === task.value)?.updatedAt ?? 'unset',
                ...providers.filter((provider) => provider.isActive).map((provider) => `${provider.id}-${provider.configurationVersion}`),
              ].join(':')}
              task={task}
              catalogs={modelCatalogs}
              providers={providers.filter((provider) => provider.isActive)}
              route={routes.find((route) => route.taskClass === task.value) ?? null}
              saving={busy === `route-${task.value}`}
              onSave={saveRoute}
              copy={copy}
            />
          ))}
        </div>
      </section>

      <section className="space-y-5">
        <SectionHeading eyebrow={copy.workforce} title={copy.boundedEmployees} description={copy.employeeDesc} />
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-3">
            {employees.map((employee) => {
              const assignment = resolveAiModelAssignment(employee.providerTaskClass, providers, routes);
              return (
              <article key={employee.id} className="rounded-card border border-border-1 bg-surface p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold text-text-1">{employee.displayName}</h3>
                      <StatusPill tone={employee.isActive ? 'good' : 'neutral'}>{employee.isActive ? copy.active : copy.paused}</StatusPill>
                      <StatusPill tone={employee.evaluationState === 'passed' ? 'good' : employee.evaluationState === 'failed' ? 'bad' : employee.evaluationState === 'stale' ? 'warning' : 'neutral'}>
                        {copy.evaluation}: {localizedValue(employee.evaluationState, copy)}
                      </StatusPill>
                    </div>
                    <p className="mt-1 text-xs text-text-3">{employee.templateName} · {employee.principalLogin}</p>
                    <p className="mt-3 text-sm text-text-2">{employee.allowedActions.join(' · ')}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy === `evaluation-${employee.id}`}
                      onClick={() => void startEvaluation(employee)}
                      className="rounded-input border border-border-1 px-3 py-2 text-xs font-semibold text-text-2 transition hover:border-border-2 hover:text-text-1 disabled:opacity-50"
                    >
                      {copy.runEvaluation}
                    </button>
                    <button
                      type="button"
                      disabled={busy === `employee-${employee.id}`}
                      onClick={() => void toggleEmployee(employee)}
                      className="rounded-input border border-border-1 px-3 py-2 text-xs font-semibold text-text-2 transition hover:border-border-2 hover:text-text-1 disabled:opacity-50"
                    >
                      {employee.isActive ? copy.pause : copy.activate}
                    </button>
                  </div>
                </div>
                <dl className="mt-5 grid gap-3 border-t border-border-1 pt-4 text-sm sm:grid-cols-2 xl:grid-cols-5">
                  <div><dt className="text-xs text-text-3">{copy.autonomy}</dt><dd className="mt-0.5 font-medium text-text-1">{localizedValue(employee.autonomyMode, copy)}</dd></div>
                  <div><dt className="text-xs text-text-3">{copy.taskRoute}</dt><dd className="mt-0.5 font-medium text-text-1">{localizedValue(employee.providerTaskClass, copy)}</dd></div>
                  <div><dt className="text-xs text-text-3">{copy.assignedModel}</dt><dd className="mt-0.5 font-medium text-text-1">{assignment ? `${assignment.providerDisplayName} / ${assignment.model}` : copy.unavailableAssignment}</dd></div>
                  <div><dt className="text-xs text-text-3">{copy.evaluationGate}</dt><dd className="mt-0.5 font-medium text-text-1">{employee.requiredEvaluation ? copy.required : copy.advisory}</dd></div>
                  <div><dt className="text-xs text-text-3">{copy.monthlyBudget}</dt><dd className="mt-0.5 font-medium text-text-1">{employee.monthlyBudgetUsd == null ? copy.notSet : `$${employee.monthlyBudgetUsd}`}</dd></div>
                </dl>
              </article>
              );
            })}
            {employees.length === 0 && <div className="rounded-card border border-dashed border-border-2 p-8 text-center text-sm text-text-3">{copy.noEmployee}</div>}
          </div>

          <aside className="h-fit rounded-card border border-border-1 bg-surface-2 p-5 xl:sticky xl:top-20">
            <h3 className="font-semibold text-text-1">{copy.createFromTemplate}</h3>
            <p className="mt-1 text-xs leading-5 text-text-3">{copy.templateHelp}</p>
            <div className="mt-5 space-y-4">
              <Field label={copy.roleTemplate}>
                <select value={selectedTemplate} onChange={(event) => setSelectedTemplate(event.target.value)} className={CONTROL_SELECT}>
                  {templates.map((template) => <option key={template.code} value={template.code}>{templateText(template, locale).name}</option>)}
                </select>
              </Field>
              {selectedTemplateData && <p className="rounded-input border border-border-1 bg-surface p-3 text-xs leading-5 text-text-2">{templateText(selectedTemplateData, locale).description}<br /><span className="text-text-3">{copy.suite}: {selectedTemplateData.evaluationSuite.code} {selectedTemplateData.evaluationSuite.version}</span></p>}
              <Field label={copy.displayName}><input value={employeeName} onChange={(event) => setEmployeeName(event.target.value)} className={CONTROL_INPUT} /></Field>
              <Field label={copy.autonomy}>
                <select value={employeeAutonomy} onChange={(event) => setEmployeeAutonomy(event.target.value as AutonomyMode)} className={CONTROL_SELECT}>
                  <option value="read_only">{copy.readOnly}</option><option value="draft_only">{copy.draftOnly}</option><option value="approval_required">{copy.approvalRequired}</option><option value="autonomous">{copy.autonomousMode}</option>
                </select>
              </Field>
              <Field label={copy.providerTaskClass}>
                <select value={employeeTaskClass} onChange={(event) => setEmployeeTaskClass(event.target.value as TaskClass)} className={CONTROL_SELECT}>
                  {tasks.map((task) => <option key={task.value} value={task.value}>{task.label}</option>)}
                </select>
              </Field>
              <div aria-live="polite" className={`rounded-input border p-3 ${selectedEmployeeAssignment?.available ? 'border-accent-border bg-accent-tint' : 'border-tone-warning-bd bg-tone-warning-bg'}`}>
                <p className={`text-xs font-medium ${selectedEmployeeAssignment?.available ? 'text-text-2' : 'text-tone-warning-fg'}`}>{copy.assignedModel}</p>
                <p className="mt-1 text-sm font-semibold text-text-1">
                  {selectedEmployeeAssignment ? `${selectedEmployeeAssignment.providerDisplayName} / ${selectedEmployeeAssignment.model}` : copy.unavailableAssignment}
                </p>
                {selectedEmployeeAssignment && (
                  <p className="mt-1 text-xs leading-5 text-text-3">
                    {selectedEmployeeAssignment.explicitRoute ? copy.routeAssignment : copy.fallbackAssignment}
                  </p>
                )}
              </div>
              <Field label={copy.monthlyBudgetUsd}><input inputMode="decimal" value={employeeBudget} onChange={(event) => setEmployeeBudget(event.target.value)} placeholder={copy.optional} className={CONTROL_INPUT} /></Field>
              <label className="flex items-start gap-3 text-sm text-text-2"><input type="checkbox" checked={employeeNeedsEvaluation} onChange={(event) => setEmployeeNeedsEvaluation(event.target.checked)} className="mt-0.5" /><span>{copy.requirePassing}</span></label>
              <button type="button" disabled={!selectedTemplateData || busy === 'employee-create'} onClick={() => void createEmployee()} className="w-full rounded-input bg-accent px-4 py-2.5 text-sm font-semibold text-text-inverse transition hover:bg-accent-hover disabled:opacity-50">
                {busy === 'employee-create' ? copy.creatingIdentity : copy.createIdentity}
              </button>
            </div>
          </aside>
        </div>
      </section>

      {evaluationRun && (
        <section className="rounded-card border border-tone-warning-bd bg-tone-warning-bg p-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div><p className="text-xs font-semibold uppercase tracking-[0.12em] text-tone-warning-fg">{copy.evaluationInProgress}</p><h2 className="mt-1 text-lg font-semibold text-text-1">{evaluationRun.suite.code} · {evaluationRun.suite.version}</h2><p className="mt-1 text-sm text-text-2">{evaluationRun.providerCode} / {evaluationRun.model}</p></div>
            <button type="button" onClick={() => setEvaluationRun(null)} className="text-xs font-medium text-text-3 hover:text-text-1">{copy.close}</button>
          </div>
          <div className="mt-5 grid gap-2 sm:grid-cols-2">
            {evaluationRun.suite.cases.map((caseId) => (
              <label key={caseId} className="flex items-center gap-3 rounded-input border border-tone-warning-bd bg-surface px-3 py-2.5 text-sm text-text-1">
                <input type="checkbox" checked={evaluationResults[caseId] ?? false} onChange={(event) => setEvaluationResults((current) => ({ ...current, [caseId]: event.target.checked }))} />
                {caseId.replaceAll('-', ' ')}
              </label>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={busy === `evaluation-complete-${evaluationRun.id}`} onClick={() => void completeEvaluation(true)} className="rounded-input bg-accent px-4 py-2 text-sm font-semibold text-text-inverse disabled:opacity-50">{copy.recordResult}</button>
            <button type="button" disabled={busy === `evaluation-complete-${evaluationRun.id}`} onClick={() => void completeEvaluation(false)} className="rounded-input border border-border-2 px-4 py-2 text-sm font-semibold text-text-2 disabled:opacity-50">{copy.markFailed}</button>
          </div>
        </section>
      )}

      <section className="space-y-5">
        <SectionHeading eyebrow={copy.evidence} title={copy.operationalMetrics} description={copy.metricsDesc} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Metric label={copy.runs} value={String(metrics.summary.runs)} />
          <Metric label={copy.successRate} value={`${Math.round(metrics.summary.successRate * 100)}%`} />
          <Metric label={copy.interventions} value={String(metrics.summary.interventions)} />
          <Metric label={copy.avgLatency} value={`${metrics.summary.averageLatencyMs} ms`} />
          <Metric label={copy.estimatedCost} value={`$${metrics.summary.estimatedCostUsd.toFixed(4)}`} />
        </div>
        <div className="overflow-x-auto rounded-card border border-border-1">
          <table className="min-w-full divide-y divide-border-1 text-left text-sm">
            <thead className="bg-surface-2 text-xs uppercase tracking-wide text-text-3"><tr><th className="px-4 py-3 font-medium">{copy.identity}</th><th className="px-4 py-3 font-medium">{copy.work}</th><th className="px-4 py-3 font-medium">{copy.provider}</th><th className="px-4 py-3 font-medium">{copy.outcome}</th><th className="px-4 py-3 font-medium">{copy.latency}</th><th className="px-4 py-3 font-medium">{copy.cost}</th></tr></thead>
            <tbody className="divide-y divide-border-1 bg-surface">
              {metrics.items.slice(0, 12).map((item) => (
                <tr key={item.id}><td className="px-4 py-3 font-medium text-text-1">{item.employeeName ?? copy.humanAssisted}</td><td className="px-4 py-3 text-text-2">{item.skillId.replaceAll('_', ' ')}</td><td className="px-4 py-3 text-text-2">{item.providerCode} / {item.model}</td><td className="px-4 py-3"><StatusPill tone={item.outcome === 'succeeded' ? 'good' : item.outcome === 'blocked' ? 'warning' : 'bad'}>{localizedValue(item.outcome, copy)}</StatusPill></td><td className="px-4 py-3 text-text-2">{item.latencyMs} ms</td><td className="px-4 py-3 text-text-2">{item.estimatedCostUsd == null ? '—' : `$${item.estimatedCostUsd.toFixed(6)}`}</td></tr>
              ))}
              {metrics.items.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-text-3">{copy.noMetrics}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

function ProviderForm({ provider, available, saving, onCancel, onSave, copy }: { provider: ProviderProfile | null; available?: string[] | null; saving: boolean; onCancel: () => void; onSave: (payload: Record<string, unknown>) => Promise<void>; copy: AiCopy }) {
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? 'openai');
  const [code, setCode] = useState(provider?.code ?? 'openai');
  const [displayName, setDisplayName] = useState(provider?.displayName ?? 'OpenAI');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? 'http://127.0.0.1:11434/v1');
  const [model, setModel] = useState(provider?.defaultModel ?? 'gpt-6-luna');
  const [networkPolicy, setNetworkPolicy] = useState<NetworkPolicy>(provider?.networkPolicy ?? 'public_only');
  const [supportsTools, setSupportsTools] = useState(provider?.supportsTools ?? true);
  const [inputCost, setInputCost] = useState(provider?.inputCostPerMillionUsd?.toString() ?? '');
  const [outputCost, setOutputCost] = useState(provider?.outputCostPerMillionUsd?.toString() ?? '');

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void onSave({
          id: provider?.id,
          code,
          displayName,
          kind,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          baseUrl: kind === 'openai_compatible' ? baseUrl : null,
          defaultModel: model,
          networkPolicy: kind === 'openai_compatible' ? networkPolicy : 'public_only',
          supportsTools,
          inputCostPerMillionUsd: inputCost.trim() ? Number(inputCost) : null,
          outputCostPerMillionUsd: outputCost.trim() ? Number(outputCost) : null,
          isActive: provider?.isActive ?? true,
        });
      }}
      className="rounded-card border border-accent-border bg-accent-tint p-5"
    >
      <div className="flex items-start justify-between gap-4"><div><h3 className="font-semibold text-text-1">{provider ? `${copy.configure}: ${provider.displayName}` : copy.addProvider}</h3><p className="mt-1 text-xs text-text-3">{copy.providerSaveHelp}</p></div><button type="button" onClick={onCancel} className="text-xs font-medium text-text-3 hover:text-text-1">{copy.cancel}</button></div>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <Field label={copy.providerType}><select value={kind} disabled={!!provider} onChange={(event) => { const next = event.target.value as ProviderKind; setKind(next); if (next === 'openai') { setCode('openai'); setDisplayName('OpenAI'); setNetworkPolicy('public_only'); } }} className={CONTROL_SELECT}><option value="openai">OpenAI</option><option value="openai_compatible">OpenAI-compatible endpoint</option></select></Field>
        <Field label={copy.providerCode}><input value={code} disabled={!!provider} onChange={(event) => setCode(event.target.value)} className={CONTROL_INPUT} /></Field>
        <Field label={copy.displayName}><input value={displayName} onChange={(event) => setDisplayName(event.target.value)} className={CONTROL_INPUT} /></Field>
        <Field label={provider?.credentialConfigured ? copy.apiKeyKeep : copy.apiKey}><input type="password" autoComplete="new-password" value={apiKey} required={!provider?.credentialConfigured} onChange={(event) => setApiKey(event.target.value)} placeholder={provider?.credentialConfigured ? copy.storedWriteOnly : copy.enterCredential} className={CONTROL_INPUT} /></Field>
        {kind === 'openai_compatible' && <Field label={copy.baseUrl}><input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://models.example.com/v1" className={CONTROL_INPUT} /></Field>}
        <Field label={kind === 'openai' ? copy.defaultModel : copy.customModelId}>
          <ModelControl key={kind} kind={kind} available={available} value={model} onChange={setModel} copy={copy} />
        </Field>
        {kind === 'openai_compatible' && <Field label={copy.networkPolicy}><select value={networkPolicy} onChange={(event) => setNetworkPolicy(event.target.value as NetworkPolicy)} className={CONTROL_SELECT}><option value="public_only">{copy.publicHttps}</option><option value="allow_private">{copy.allowPrivate}</option></select></Field>}
        <Field label={copy.inputCost}><input inputMode="decimal" value={inputCost} onChange={(event) => setInputCost(event.target.value)} placeholder={copy.optional} className={CONTROL_INPUT} /></Field>
        <Field label={copy.outputCost}><input inputMode="decimal" value={outputCost} onChange={(event) => setOutputCost(event.target.value)} placeholder={copy.optional} className={CONTROL_INPUT} /></Field>
      </div>
      {kind === 'openai_compatible' && networkPolicy === 'allow_private' && <div className="mt-4 rounded-input border border-tone-warning-bd bg-tone-warning-bg p-3 text-xs leading-5 text-tone-warning-fg">{copy.privateWarning}</div>}
      <label className="mt-4 flex items-center gap-3 text-sm text-text-2"><input type="checkbox" checked={supportsTools} onChange={(event) => setSupportsTools(event.target.checked)} />{copy.providerSupportsTools}</label>
      <button type="submit" disabled={saving} className="mt-5 rounded-input bg-accent px-4 py-2 text-sm font-semibold text-text-inverse transition hover:bg-accent-hover disabled:opacity-50">{saving ? copy.verifying : copy.verifySave}</button>
    </form>
  );
}

function RouteEditor({ task, providers, catalogs, route, saving, onSave, copy }: { task: { value: TaskClass; label: string; description: string }; providers: ProviderProfile[]; catalogs: Record<string, string[] | null>; route: ProviderRoute | null; saving: boolean; onSave: (taskClass: TaskClass, providerProfileId: string, model: string) => Promise<void>; copy: AiCopy }) {
  const initialProviderId = route?.providerProfileId ?? providers[0]?.id ?? '';
  const [providerId, setProviderId] = useState(initialProviderId);
  const selectedProvider = providers.find((provider) => provider.id === providerId) ?? providers[0];
  const [model, setModel] = useState(route?.model ?? selectedProvider?.defaultModel ?? '');

  return (
    <div className="grid gap-4 p-4 md:grid-cols-[minmax(12rem,1fr)_minmax(12rem,1fr)_minmax(12rem,1fr)_auto] md:items-end">
      <div><p className="text-sm font-semibold text-text-1">{task.label}</p><p className="mt-1 text-xs text-text-3">{task.description}</p></div>
      <Field label={copy.provider}><select value={providerId} onChange={(event) => { setProviderId(event.target.value); const next = providers.find((provider) => provider.id === event.target.value); if (next) setModel(next.defaultModel); }} className={CONTROL_SELECT}><option value="" disabled>{copy.selectProvider}</option>{providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.displayName}</option>)}</select></Field>
      <Field label={selectedProvider?.kind === 'openai' ? copy.model : copy.customModelId}>
        <ModelControl key={providerId} kind={selectedProvider?.kind ?? 'openai_compatible'} available={catalogs[providerId]} value={model} onChange={setModel} copy={copy} />
      </Field>
      <button type="button" disabled={!providerId || !model.trim() || saving} onClick={() => void onSave(task.value, providerId, model.trim())} className="rounded-input border border-border-2 px-4 py-2 text-sm font-semibold text-text-2 transition hover:border-accent hover:text-text-1 disabled:opacity-50">{saving ? copy.saving : copy.saveRoute}</button>
    </div>
  );
}

function ModelControl({ kind, available, value, onChange, copy }: { kind: ProviderKind; available?: string[] | null; value: string; onChange: (value: string) => void; copy: AiCopy }) {
  const [manual, setManual] = useState(false);
  if (kind === 'openai' && manual) {
    return <input autoFocus required maxLength={160} value={value} onChange={event => onChange(event.target.value)} className={CONTROL_INPUT} />;
  }
  if (kind === 'openai') {
    return (
      <select value={value} onChange={(event) => {
        if (!event.target.value) setManual(true);
        onChange(event.target.value);
      }} className={CONTROL_SELECT}>
        {modelOptionsWithCurrent(value, available === null ? [] : available).map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        <option value="">{copy.enterModel}</option>
      </select>
    );
  }

  return (
    <>
      <input value={value} onChange={(event) => onChange(event.target.value)} className={CONTROL_INPUT} />
      <span className="mt-1.5 block text-xs leading-5 text-text-3">{copy.customModelHelp}</span>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1.5 block text-xs font-medium text-text-3">{label}</span>{children}</label>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-card border border-border-1 bg-surface p-4"><p className="text-xs text-text-3">{label}</p><p className="mt-1 text-xl font-semibold tracking-tight text-text-1">{value}</p></div>;
}
