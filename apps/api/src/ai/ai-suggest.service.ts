import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { buildChatCompletionTuning } from './ai-chat-parameters';
import { AiClientFactory } from './ai-client.factory';
import { ActionRegistryService } from './action-registry.service';
import { EntityResolverService } from './entity-resolver.service';
import { SCREEN_REGISTRY } from './screen-registry';
import type {
  ActionDef,
  ActionSuggestion,
  NavigationSuggestion,
  SuggestActionRequest,
  SuggestActionResponse,
} from './ai-action.types';
import type { AuthUser } from '../auth/auth.types';

interface OpenAiActionResult {
  type: 'action';
  actionName: string;
  params: Record<string, string | number | boolean>;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

interface OpenAiNavigateResult {
  type: 'navigate';
  path: string;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

interface OpenAiNoneResult {
  type: 'none';
  explanation: string;
}

type OpenAiResult = OpenAiActionResult | OpenAiNavigateResult | OpenAiNoneResult;

// Legacy shape returned when actionName is at the top level (old prompt format fallback)
interface OpenAiLegacySuggestion {
  actionName: string | null;
  params: Record<string, string | number | boolean>;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

const ENTITY_PATTERN = /(SO|RFQ|PO|SH|QT)-\d+/i;

@Injectable()
export class AiSuggestService {
  private readonly logger = new Logger(AiSuggestService.name);

  constructor(
    private readonly actionRegistry: ActionRegistryService,
    private readonly entityResolver: EntityResolverService,
    private readonly prisma: PrismaService,
    private readonly aiFactory: AiClientFactory,
  ) {}

  async suggest(req: SuggestActionRequest, user: AuthUser): Promise<SuggestActionResponse> {
    const lang = req.lang ?? 'ru';
    const userMessage = req.userMessage?.trim();
    const startMs = Date.now();

    if (!userMessage) {
      return { suggestion: null, navigation: null, message: this.emptyMessage(lang) };
    }

    // Fast path: if the message contains an entity number, resolve directly without OpenAI
    const entityMatch = userMessage.match(ENTITY_PATTERN);
    if (entityMatch) {
      const tenantId = user.tenantId ?? 'default';
      let resolvedUrl: string | null = null;
      try {
        resolvedUrl = await this.entityResolver.resolve(entityMatch[0], tenantId);
      } catch (err) {
        this.logger.error(`EntityResolver fast-path failed: ${err}`);
      }

      if (resolvedUrl) {
        const nav: NavigationSuggestion = {
          targetUrl: resolvedUrl,
          screenDescription: this.describeUrl(resolvedUrl),
          confidence: 'high',
          explanation: this.buildEntityExplanation(entityMatch[0], resolvedUrl, lang),
        };
        const response = { suggestion: null, navigation: nav, message: nav.explanation };
        this.logInteraction({ user, lang, question: userMessage, answer: nav.explanation, sourceType: 'navigate', durationMs: Date.now() - startMs }).catch(() => undefined);
        return response;
      }
      // Fall through to OpenAI if resolver returns null
    }

    const availableActions = this.actionRegistry.getForUser(user.permissions);

    if (!(await this.aiFactory.isAvailable())) {
      return { suggestion: null, navigation: null, message: this.notConfiguredMessage(lang) };
    }

    let parsed: OpenAiResult | null = null;
    let tokensUsed: number | undefined;
    try {
      const result = await this.callOpenAi(userMessage, availableActions, lang, req.context);
      parsed = result.parsed;
      tokensUsed = result.tokensUsed;
    } catch (err) {
      this.logger.error(`AI suggest OpenAI call failed: ${err}`);
      return { suggestion: null, navigation: null, message: this.errorMessage(lang) };
    }

    if (!parsed) {
      return { suggestion: null, navigation: null, message: this.noMatchMessage(lang) };
    }

    let response: SuggestActionResponse;
    let sourceType: string;

    if (parsed.type === 'navigate') {
      const screen = SCREEN_REGISTRY.find((s) => s.path === parsed.path);
      if (!screen) {
        return { suggestion: null, navigation: null, message: parsed.explanation ?? this.noMatchMessage(lang) };
      }
      const nav: NavigationSuggestion = {
        targetUrl: screen.path,
        screenDescription: screen.description,
        confidence: parsed.confidence,
        explanation: parsed.explanation,
      };
      response = { suggestion: null, navigation: nav, message: nav.explanation };
      sourceType = 'navigate';
    } else if (parsed.type === 'action') {
      const action = this.actionRegistry.findByName(parsed.actionName);
      if (!action) {
        return { suggestion: null, navigation: null, message: this.noMatchMessage(lang) };
      }
      const suggestedUrl = this.buildUrl(action, parsed.params);
      const suggestion: ActionSuggestion = {
        action,
        filledParams: parsed.params,
        suggestedUrl,
        confidence: parsed.confidence,
        explanation: parsed.explanation,
      };
      response = { suggestion, navigation: null, message: parsed.explanation };
      sourceType = 'action';
    } else {
      // type === 'none'
      response = {
        suggestion: null,
        navigation: null,
        message: parsed.explanation ?? this.noMatchMessage(lang),
      };
      sourceType = 'none';
    }

    this.logInteraction({
      user, lang, question: userMessage, answer: response.message,
      sourceType, tokensUsed, durationMs: Date.now() - startMs,
    }).catch(() => undefined);

    return response;
  }

  private async callOpenAi(
    userMessage: string,
    actions: ActionDef[],
    lang: string,
    context?: string,
  ): Promise<{ parsed: OpenAiResult | null; tokensUsed?: number }> {
    const actionsJson = JSON.stringify(
      actions.map((a) => ({
        name: a.name,
        description: a.description,
        parameters: a.parameters.map((p) => ({
          name: p.name,
          type: p.type,
          description: p.description,
          required: p.required,
          enumValues: p.enumValues,
        })),
      })),
      null,
      2,
    );

    const screensJson = JSON.stringify(
      SCREEN_REGISTRY.map((s) => ({
        path: s.path,
        description: s.description,
      })),
      null,
      2,
    );

    const langNote =
      lang === 'he' ? 'Answer in Hebrew.' : lang === 'en' ? 'Answer in English.' : 'Answer in Russian.';

    const systemPrompt = `You are an AI assistant for Toplegen, a B2B trade operations platform.
The user described what they want to do. Determine whether they want to:
1. Perform an action (create/modify something) — match to available actions.
2. Navigate to a screen (open/find/show/go to) — match to available screens.
3. Neither — return type "none".

Available actions (JSON):
${actionsJson}

Available screens (JSON):
${screensJson}

Rules:
- If the user clearly wants to create or modify something, return type "action" with the matching actionName.
- If the user wants to open, find, show, or navigate to a section/feature, return type "navigate" with the matching path.
- If the user's intent matches an entity number pattern (SO-xxx, RFQ-xxx, etc.) use "navigate" to the most appropriate list screen.
- If no action or screen matches, return type "none".
- For actions: extract only params that are clearly mentioned — do not invent values.
- ${langNote}
- Always respond with valid JSON only, no markdown, no explanation outside the JSON.

Response format (choose ONE):
{ "type": "action", "actionName": "quotation.create", "params": { "companyName": "Acme" }, "confidence": "high" | "medium" | "low", "explanation": "..." }
{ "type": "navigate", "path": "/app/settings/pricing", "confidence": "high" | "medium" | "low", "explanation": "..." }
{ "type": "none", "explanation": "..." }

The "explanation" field is a short, friendly message shown directly to the user (e.g. "Opening pricing rules" or "Creating a quotation for Acme"). Do NOT explain your reasoning. Do NOT start with "The user...". Write in the user's language.`;

    const userContent = context
      ? `Current page: ${context}\n\nUser request: ${userMessage}`
      : `User request: ${userMessage}`;

    const { config, client: openai } = await this.aiFactory.getClientBundle('assistant');
    const completion = await openai.chat.completions.create({
      model: config.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      ...buildChatCompletionTuning(config.model, 400, 0.1),
      response_format: { type: 'json_object' },
    });

    const tokensUsed = completion.usage?.total_tokens;
    const raw = completion.choices[0]?.message?.content ?? '';
    try {
      const parsed = JSON.parse(raw) as OpenAiResult | OpenAiLegacySuggestion;

      // Handle legacy shape (no "type" field) for backwards compatibility
      if (!('type' in parsed)) {
        const legacy = parsed as OpenAiLegacySuggestion;
        if (!legacy.actionName) {
          return { parsed: { type: 'none', explanation: legacy.explanation }, tokensUsed };
        }
        return {
          parsed: {
            type: 'action',
            actionName: legacy.actionName,
            params: legacy.params ?? {},
            confidence: legacy.confidence,
            explanation: legacy.explanation,
          },
          tokensUsed,
        };
      }

      return { parsed: parsed as OpenAiResult, tokensUsed };
    } catch {
      this.logger.error(`Failed to parse OpenAI JSON: ${raw}`);
      return { parsed: null, tokensUsed };
    }
  }

  private async logInteraction(params: {
    user: AuthUser;
    lang: string;
    question: string;
    answer: string;
    sourceType: string;
    tokensUsed?: number;
    durationMs: number;
  }): Promise<void> {
    if (!this.prisma.connectionEnabled) return;
    if (!params.user.tenantId) {
      this.logger.warn(`AI suggest log: missing tenantId for user ${params.user.id} — skipping log`);
      return;
    }
    try {
      await this.prisma.aiInteractionLog.create({
        data: {
          tenantId: params.user.tenantId,
          userId: params.user.id,
          source: 'suggest',
          lang: params.lang,
          question: params.question.slice(0, 500),
          answer: params.answer.slice(0, 1000),
          sourceType: params.sourceType,
          tokensUsed: params.tokensUsed ?? null,
          durationMs: params.durationMs,
        },
      });
    } catch (err) {
      this.logger.warn(`Failed to log AI suggest interaction: ${err}`);
    }
  }

  private buildUrl(action: ActionDef, params: Record<string, string | number | boolean>): string {
    if (!action.urlTemplate) return action.targetUrl;

    const [basePart, ...rest] = action.urlTemplate.split('?');
    const queryTemplate = rest.join('?');

    let base = basePart ?? action.targetUrl;
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        base = base.replace(`{{${key}}}`, encodeURIComponent(String(value)));
      }
    }
    base = base.replace(/\{\{[^}]+\}\}/g, '');

    if (!queryTemplate) return base;

    const filledParts = queryTemplate.split('&').map((part) => {
      let p = part;
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          p = p.replace(`{{${key}}}`, encodeURIComponent(String(value)));
        }
      }
      return p;
    }).filter((p) => !p.includes('{{'));

    return filledParts.length > 0 ? `${base}?${filledParts.join('&')}` : base;
  }

  private describeUrl(url: string): string {
    const path = url.split('?')[0] ?? url;
    // Strip trailing UUID segment to find the list path
    const listPath = path.replace(/\/[0-9a-f-]{36}$/, '');
    const screen = SCREEN_REGISTRY.find((s) => s.path === listPath || s.path === path);
    return screen?.description ?? listPath;
  }

  private buildEntityExplanation(ref: string, url: string, lang: string): string {
    const upper = ref.toUpperCase();
    if (lang === 'he') return `פותח ${upper}…`;
    if (lang === 'en') return `Opening ${upper}…`;
    return `Открываю ${upper}…`;
  }

  private emptyMessage(lang: string): string {
    const m: Record<string, string> = {
      ru: 'Опишите, что вы хотите сделать.',
      en: 'Please describe what you want to do.',
      he: 'אנא תאר מה ברצונך לעשות.',
    };
    return m[lang] ?? m['ru']!;
  }

  private notConfiguredMessage(lang: string): string {
    const m: Record<string, string> = {
      ru: 'ИИ не подключён. Администратор может настроить его в Настройки → AI.',
      en: 'AI is not configured. An administrator can set it up in Settings → AI.',
      he: 'AI לא מוגדר. מנהל יכול להגדיר אותו בהגדרות → AI.',
    };
    return m[lang] ?? m['ru']!;
  }

  private errorMessage(lang: string): string {
    const m: Record<string, string> = {
      ru: 'Не удалось получить ответ от ИИ. Попробуйте позже.',
      en: 'Could not get a response from the AI. Please try again later.',
      he: 'לא ניתן לקבל תגובה מה-AI. נסה שוב מאוחר יותר.',
    };
    return m[lang] ?? m['ru']!;
  }

  private noMatchMessage(lang: string): string {
    const m: Record<string, string> = {
      ru: 'Не удалось подобрать действие для вашего запроса. Попробуйте переформулировать.',
      en: 'Could not find a matching action for your request. Try rephrasing.',
      he: 'לא נמצאה פעולה מתאימה לבקשתך. נסה לנסח מחדש.',
    };
    return m[lang] ?? m['ru']!;
  }
}
