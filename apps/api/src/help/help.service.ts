import fs from 'node:fs';
import path from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import { effectivePromisedDate, salesOrderPromiseFields } from '../sales-orders/sales-order-promise';
import { AI_PROVIDER, IAiProvider } from './ai-provider.interface';
import type {
  EntityContext,
  HelpAskRequest,
  HelpAskResponse,
  HelpChunk,
  KnowledgeBase,
} from './help.types';

// BUG-143: the help/AI entity lookups must respect the actor's module read
// permissions — otherwise asking the assistant "status of SO-2026-0001" leaked
// the customer/amount/responsible to a user without sales_order.read. Maps each
// entity context type to the permission the normal UI route requires.
const ENTITY_PERMISSION: Record<EntityContext['entityType'], string> = {
  salesOrder: 'sales_order.read',
  purchaseOrder: 'purchase_order.read',
  rfq: 'rfq.read',
  shipment: 'shipment.read',
  company: 'companies.read',
  quotation: 'quotation.read',
  claim: 'claim.read',
};

/**
 * True when the caller may read the given entity type. `permissions === undefined`
 * means a trusted internal caller (internal-staff help / landing) with no actor —
 * preserve full access; a tenant user always passes an explicit array.
 */
function canRead(
  permissions: string[] | undefined,
  entityType: EntityContext['entityType'],
): boolean {
  if (permissions === undefined) return true;
  return permissions.includes(ENTITY_PERMISSION[entityType]);
}

const TOP_K = 5;
// BUG-112 — confidence threshold lowered from 0.25 → 0.20 so partially-relevant
// chunks reach the LLM context. Below this we still expose them as suggestions
// (see SUGGEST_THRESHOLD) instead of telling the user "ask your manager".
const CONFIDENT_THRESHOLD = 0.2;
const SUGGEST_THRESHOLD = 0.05;
const KB_PATH = path.resolve(__dirname, 'knowledge-base.json');
const CJK_TEXT = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

const SEARCH_STOP_WORDS = new Set([
  'как', 'что', 'это', 'для', 'или', 'мне', 'наш', 'the', 'how', 'what', 'with',
  'from', 'this', 'that', 'and', 'you', 'your', 'של', 'איך', 'את', 'עם',
]);

const SEARCH_TERM_GROUPS: readonly (readonly string[])[] = [
  ['ai', 'ии', 'агент', 'agent', 'mcp', 'openclaw', 'chatgpt', 'claude'],
  ['connect', 'подключ', 'соедин', 'добав', 'настро', 'חבר'],
  ['email', 'почт', 'письм', 'mail', 'דואר'],
  ['quote', 'quotation', 'котиров', 'предлож', 'кп', 'הצעה'],
  ['rfq', 'запрос', 'בקשה'],
];

function stemSearchToken(raw: string): string {
  const token = raw.toLocaleLowerCase().replaceAll('ё', 'е');
  if (token.length < 4) return token;

  const russianSuffixes = [
    'ениями', 'ение', 'ения', 'енный', 'енная', 'енные',
    'ировать', 'овать', 'ывать', 'ивать', 'иями', 'ами', 'ями', 'ого', 'ему',
    'ить', 'ать', 'ять', 'еть', 'ться', 'ов', 'ев', 'ий', 'ый', 'ая', 'ое',
    'ые', 'ого', 'ому', 'ам', 'ям', 'ах', 'ях', 'ом', 'ем', 'а', 'я', 'ы',
    'и', 'у', 'ю', 'е',
  ];
  for (const suffix of russianSuffixes) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      return token.slice(0, -suffix.length);
    }
  }

  for (const suffix of ['ing', 'ed', 'es', 's']) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      return token.slice(0, -suffix.length);
    }
  }
  return token;
}

function canonicalSearchTerm(raw: string): string {
  const stem = stemSearchToken(raw);
  for (const group of SEARCH_TERM_GROUPS) {
    if (group.some((candidate) => stem.startsWith(candidate) || candidate.startsWith(stem))) {
      return group[0]!;
    }
  }
  return stem;
}

function searchTerms(value: string): string[] {
  const tokens = value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replaceAll('ё', 'е')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(tokens
    .filter((token) => token.length >= 2 && !SEARCH_STOP_WORDS.has(token))
    .map(canonicalSearchTerm))];
}

function hasSearchTerm(haystack: ReadonlySet<string>, term: string): boolean {
  return [...haystack].some((candidate) =>
    candidate === term ||
    (candidate.length >= 3 && term.length >= 3 &&
      (candidate.startsWith(term) || term.startsWith(candidate))),
  );
}

export interface ProductHelpSearchResult {
  chunk: HelpChunk;
  score: number;
}

// Semantic router signals
const DATA_SIGNALS =
  /\b(статус|status|баланс|balance|сумма|amount|долг|debt|просроч|overdue|покажи|show\s+me|что\s+с\b|what.{0,10}status|итого|total|остаток|оплачен)\b/i;
const DOC_SIGNALS =
  /\b(как|how\s+to|что\s+такое|what\s+is|объясни|explain|процесс|workflow|шаги|steps|настрои|configur|guide|мануал|manual|инструкц)\b/i;

// ---------------------------------------------------------------------------
// Prompt injection defense: strip control chars and newlines from field values
// ---------------------------------------------------------------------------
function sanitize(value: string | null | undefined): string {
  if (!value) return '';
  // Replace newlines, carriage returns, and other control chars with a space
  // This prevents injected newlines from breaking prompt structure
  return value.replace(/[\r\n\t\x00-\x1F\x7F]/g, ' ').trim();
}

// Safely format an error for logging (avoids "[object Object]")
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

@Injectable()
export class HelpService implements OnModuleInit {
  private readonly logger = new Logger(HelpService.name);
  private chunks: HelpChunk[] = [];
  private kbBuildAt = '';

  constructor(
    @Optional()
    @Inject(AI_PROVIDER)
    private readonly aiProvider: IAiProvider | null,
    // Nullable constructor types emit `Object` as TypeScript design metadata.
    // Keep the optional test/fallback contract, but name the Nest tokens
    // explicitly so production Help receives the live database and request
    // tenant context instead of silently resolving both dependencies to null.
    @Optional()
    @Inject(PrismaService)
    private readonly prisma: PrismaService | null,
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContext: TenantContextService | null,
  ) {}

  onModuleInit() {
    this.loadKnowledgeBase();

    if (!this.aiProvider) {
      this.logger.warn(
        'No AI provider configured — help RAG will use fallback mode (no embeddings)',
      );
    }
  }

  private loadKnowledgeBase() {
    if (!fs.existsSync(KB_PATH)) {
      this.logger.warn(
        `Knowledge base not found at ${KB_PATH} — run scripts/build-help-index.ts to generate it`,
      );
      return;
    }
    try {
      const raw = fs.readFileSync(KB_PATH, 'utf-8');
      const kb = JSON.parse(raw) as KnowledgeBase;
      this.chunks = kb.chunks;
      this.kbBuildAt = kb.buildAt;
      this.logger.log(
        `Loaded ${this.chunks.length} help chunks (built ${this.kbBuildAt})`,
      );
    } catch (err) {
      this.logger.error(`Failed to load knowledge base: ${errMsg(err)}`);
    }
  }

  /**
   * Deterministic product-documentation retrieval for the in-app AI agent and
   * as a lexical safety net for semantic RAG. This intentionally searches the
   * built-in Toplegen manuals, not the tenant-owned company wiki.
   */
  searchProductDocs(
    question: string,
    lang = 'ru',
    limit = TOP_K,
  ): ProductHelpSearchResult[] {
    const queryTerms = searchTerms(question);
    if (queryTerms.length === 0 || this.chunks.length === 0) return [];

    const sameLanguage = this.chunks.filter((chunk) => chunk.lang === lang);
    const candidates = sameLanguage.length > 0 ? sameLanguage : this.chunks;

    return candidates
      .map((chunk) => {
        const titleTerms = new Set(searchTerms(chunk.title));
        const subtitleTerms = new Set(searchTerms(chunk.subtitle));
        const contentTerms = new Set(searchTerms(chunk.content));
        const matched = new Set<string>();
        let rawScore = 0;

        for (const term of queryTerms) {
          if (hasSearchTerm(titleTerms, term)) {
            rawScore += 8;
            matched.add(term);
          } else if (hasSearchTerm(subtitleTerms, term)) {
            rawScore += 5;
            matched.add(term);
          } else if (hasSearchTerm(contentTerms, term)) {
            rawScore += 1;
            matched.add(term);
          }
        }

        const coverage = matched.size / queryTerms.length;
        if (rawScore < 4 || coverage < 0.5) return null;
        const score = Math.min(0.95, 0.25 + coverage * 0.35 + Math.min(rawScore, 20) / 50);
        return { chunk, score };
      })
      .filter((result): result is ProductHelpSearchResult => result !== null)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, limit));
  }

  // ---------------------------------------------------------------------------
  // Semantic router: classify the query type before fetching context
  // ---------------------------------------------------------------------------

  private classifyQuery(question: string): 'data' | 'docs' | 'ambiguous' {
    // Direct entity reference → structured data query
    if (/(SO|PO|RFQ|SH)-\d+/i.test(question)) return 'data';
    // How-to / process / explain → documentation
    if (DOC_SIGNALS.test(question)) return 'docs';
    // Balance / status / amount → structured data
    if (DATA_SIGNALS.test(question)) return 'data';
    return 'ambiguous';
  }

  // ---------------------------------------------------------------------------
  // Main ask method
  // ---------------------------------------------------------------------------

  async ask(req: HelpAskRequest, actor?: AuthUser): Promise<HelpAskResponse> {
    const startMs = Date.now();
    const actorId = actor?.id;
    // undefined = trusted internal caller (internal-staff help) → full access.
    const permissions = actor ? actor.permissions ?? [] : undefined;
    const lang = req.lang ?? 'ru';
    const question = req.question.trim();

    if (!question) {
      return { answer: 'Задайте вопрос.', sources: [] };
    }

    // No AI provider or KB → graceful fallback
    if (!this.aiProvider || this.chunks.length === 0) {
      return this.fallbackAnswer(question, lang);
    }

    const tenantId = this.tenantContext?.getTenantId() ?? 'default';
    const queryType = this.classifyQuery(question);

    // Track which entity IDs are already loaded to avoid duplicates
    const loadedEntityIds = new Set<string>();

    // 1. Fetch business context (non-blocking)
    let businessContext: string | null = null;
    const needsBusinessContext = queryType !== 'docs';

    if (needsBusinessContext && this.prisma?.connectionEnabled) {
      try {
        const parts: string[] = [];

        // Pre-load entity context from URL if provided (even if not mentioned in question)
        if (req.entityContext) {
          const contextText = await this.fetchEntityById(
            req.entityContext,
            tenantId,
            permissions,
          );
          if (contextText) {
            parts.push(contextText);
            loadedEntityIds.add(req.entityContext.entityId);
          }
        }

        // Extract entity refs from the question text, skip already-loaded entities
        const refText = await this.fetchBusinessContextFromRefs(
          question,
          tenantId,
          loadedEntityIds,
          permissions,
        );
        if (refText) parts.push(refText);

        businessContext = parts.length > 0 ? parts.join('\n\n') : null;
      } catch (err) {
        this.logger.warn(
          `Business context lookup failed (continuing with docs only): ${errMsg(err)}`,
        );
      }
    }

    // 2. Fetch documentation context via RAG
    // Skip RAG for 'data'-classified queries where we already have business data
    const needsRag =
      queryType === 'docs' || queryType === 'ambiguous' || !businessContext;

    let top: Array<{ chunk: HelpChunk; score: number }> = [];
    // BUG-112 — keep low-score topics around as soft suggestions when nothing
    // clears the confidence threshold. Better to show "you might want to read…"
    // with three real topic links than capitulate.
    let suggestions: Array<{ chunk: HelpChunk; score: number }> = [];
    if (needsRag) {
      try {
        const lexical = this.searchProductDocs(question, lang, TOP_K);
        const result = await this.aiProvider.embed(question);
        const scored = this.chunks.map((chunk) => ({
          chunk,
          score: cosineSimilarity(result.embedding, chunk.embedding),
        }));
        scored.sort((a, b) => b.score - a.score);
        const combined = new Map<string, { chunk: HelpChunk; score: number }>();
        for (const item of [...scored.slice(0, TOP_K), ...lexical]) {
          const previous = combined.get(item.chunk.id);
          if (!previous || item.score > previous.score) combined.set(item.chunk.id, item);
        }
        const topK = [...combined.values()]
          .sort((a, b) => b.score - a.score)
          .slice(0, TOP_K);
        top = topK.filter((s) => s.score > CONFIDENT_THRESHOLD);
        if (top.length === 0) {
          suggestions = topK
            .filter((s) => s.score > SUGGEST_THRESHOLD)
            .slice(0, 5);
        }
      } catch (err) {
        this.logger.error(`Embedding failed: ${errMsg(err)}`);
        if (!businessContext) return this.fallbackAnswer(question, lang);
      }
    }

    // 3. Determine source type
    const hasDocContext = top.length > 0;
    const hasDataContext = !!businessContext;

    if (!hasDocContext && !hasDataContext) {
      // BUG-112 — soft fallback: surface the closest topics + support CTA
      // instead of "ask your manager".
      if (suggestions.length > 0) {
        return {
          answer: this.softFallbackMessage(lang, suggestions),
          sources: suggestions.map((s) => ({
            title: s.chunk.title,
            subtitle: s.chunk.subtitle,
          })),
          fallback: true,
        };
      }
      return {
        answer: this.noResultMessage(lang),
        sources: [],
        fallback: true,
      };
    }

    let sourceType: 'docs' | 'data' | 'both';
    let userMessage: string;

    if (hasDataContext && hasDocContext) {
      sourceType = 'both';
      const docContext = top
        .map(
          (s, i) =>
            `[${i + 1}] ${s.chunk.title}${s.chunk.subtitle ? ' — ' + s.chunk.subtitle : ''}\n${s.chunk.content}`,
        )
        .join('\n\n---\n\n');
      userMessage = `Business data:\n\n${businessContext}\n\n---\n\nDocumentation:\n\n${docContext}\n\n---\n\nQuestion: ${question}`;
    } else if (hasDataContext) {
      sourceType = 'data';
      userMessage = `Business data:\n\n${businessContext}\n\n---\n\nQuestion: ${question}`;
    } else {
      sourceType = 'docs';
      const docContext = top
        .map(
          (s, i) =>
            `[${i + 1}] ${s.chunk.title}${s.chunk.subtitle ? ' — ' + s.chunk.subtitle : ''}\n${s.chunk.content}`,
        )
        .join('\n\n---\n\n');
      userMessage = `Context from documentation:\n\n${docContext}\n\n---\n\nQuestion: ${question}`;
    }

    const systemPrompt = this.buildSystemPrompt(lang, hasDataContext);

    // 4. Generate answer
    let answer: string;
    let tokensUsed: number | undefined;
    try {
      const result = await this.aiProvider.chat(
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessage },
        ],
        { temperature: 0.2, maxTokens: 800 },
      );
      answer = result.content || this.noResultMessage(lang);
      tokensUsed = result.tokensUsed;
    } catch (err) {
      this.logger.error(`Chat completion failed: ${errMsg(err)}`);
      return this.fallbackAnswer(question, lang);
    }

    // 5. Log interaction (non-blocking)
    const durationMs = Date.now() - startMs;
    this.logInteraction({
      tenantId,
      userId: actorId ?? 'unknown',
      lang,
      question,
      answer,
      sourceType,
      tokensUsed,
      durationMs,
    }).catch((err) =>
      this.logger.warn(`AI interaction log failed: ${errMsg(err)}`),
    );

    return {
      answer,
      sources: top.map((s) => ({
        title: s.chunk.title,
        subtitle: s.chunk.subtitle,
      })),
      sourceType,
    };
  }

  // ---------------------------------------------------------------------------
  // Entity context pre-loading by UUID (from URL, not from user message)
  // ---------------------------------------------------------------------------

  private async fetchEntityById(
    ctx: EntityContext,
    tenantId: string,
    permissions: string[] | undefined,
  ): Promise<string | null> {
    if (!this.prisma) return null;

    // BUG-143: default-deny — never surface an entity the actor can't read in
    // the normal UI. Silently skip (the assistant answers from docs only).
    if (!canRead(permissions, ctx.entityType)) return null;

    try {
      switch (ctx.entityType) {
        case 'salesOrder': {
          const order = await this.prisma.salesOrder.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              orderNo: true,
              status: true,
              customerCompanyName: true,
              totalAmount: true,
              currencyCode: true,
              ...salesOrderPromiseFields,
              responsibleUserName: true,
              nextAction: true,
            },
          });
          if (!order) return null;
          const promisedDate = effectivePromisedDate(order);
          return (
            `Current page — Sales Order ${sanitize(order.orderNo)}:\n` +
            `  Customer: ${sanitize(order.customerCompanyName)}\n` +
            `  Status: ${sanitize(order.status)}\n` +
            `  Total: ${sanitize(order.totalAmount)} ${sanitize(order.currencyCode)}\n` +
            (promisedDate
              ? `  Promised delivery: ${promisedDate}\n`
              : '') +
            `  Responsible: ${sanitize(order.responsibleUserName)}\n` +
            (order.nextAction
              ? `  Next action: ${sanitize(order.nextAction)}`
              : '')
          );
        }
        case 'purchaseOrder': {
          const po = await this.prisma.procPurchaseOrder.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              poNo: true,
              status: true,
              supplierCompanyName: true,
              totalAmount: true,
              etaDate: true,
              responsibleUser: true,
              nextAction: true,
              linkedOrderNo: true,
            },
          });
          if (!po) return null;
          return (
            `Current page — Purchase Order ${sanitize(po.poNo)}:\n` +
            `  Supplier: ${sanitize(po.supplierCompanyName)}\n` +
            `  Status: ${sanitize(po.status)}\n` +
            `  Total: ${sanitize(po.totalAmount)}\n` +
            (po.etaDate ? `  ETA: ${po.etaDate}\n` : '') +
            (po.linkedOrderNo
              ? `  Linked SO: ${sanitize(po.linkedOrderNo)}\n`
              : '') +
            `  Responsible: ${sanitize(po.responsibleUser)}\n` +
            (po.nextAction ? `  Next action: ${sanitize(po.nextAction)}` : '')
          );
        }
        case 'rfq': {
          const rfq = await this.prisma.salesRfq.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              rfqNo: true,
              status: true,
              requesterCompanyName: true,
              responsibleUserName: true,
              receivedAt: true,
              targetResponseAt: true,
              nextAction: true,
            },
          });
          if (!rfq) return null;
          return (
            `Current page — RFQ ${sanitize(rfq.rfqNo)}:\n` +
            `  Requester: ${sanitize(rfq.requesterCompanyName)}\n` +
            `  Status: ${sanitize(rfq.status)}\n` +
            `  Received: ${rfq.receivedAt.toISOString().slice(0, 10)}\n` +
            (rfq.targetResponseAt
              ? `  Target response: ${rfq.targetResponseAt.toISOString().slice(0, 10)}\n`
              : '') +
            `  Responsible: ${sanitize(rfq.responsibleUserName)}\n` +
            (rfq.nextAction ? `  Next action: ${sanitize(rfq.nextAction)}` : '')
          );
        }
        case 'shipment': {
          const shipment = await this.prisma.logShipment.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              shipmentNo: true,
              status: true,
              routeLabel: true,
              carrierName: true,
              etaDate: true,
              linkedSalesOrderNo: true,
              linkedPurchaseOrderNo: true,
              nextAction: true,
            },
          });
          if (!shipment) return null;
          return (
            `Current page — Shipment ${sanitize(shipment.shipmentNo)}:\n` +
            `  Route: ${sanitize(shipment.routeLabel)}\n` +
            `  Status: ${sanitize(shipment.status)}\n` +
            `  Carrier: ${sanitize(shipment.carrierName)}\n` +
            (shipment.etaDate ? `  ETA: ${shipment.etaDate}\n` : '') +
            (shipment.linkedSalesOrderNo
              ? `  Linked SO: ${sanitize(shipment.linkedSalesOrderNo)}\n`
              : '') +
            (shipment.linkedPurchaseOrderNo
              ? `  Linked PO: ${sanitize(shipment.linkedPurchaseOrderNo)}\n`
              : '') +
            (shipment.nextAction
              ? `  Next action: ${sanitize(shipment.nextAction)}`
              : '')
          );
        }
        case 'company': {
          const company = await this.prisma.crmCompany.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              displayName: true,
              legalName: true,
              countryCode: true,
              isActive: true,
              roles: { select: { roleType: true } },
            },
          });
          if (!company) return null;
          const roleList =
            company.roles.map((r) => sanitize(r.roleType)).join(', ') || 'none';
          return (
            `Current page — Company: ${sanitize(company.displayName)} (${sanitize(company.legalName)})\n` +
            `  Country: ${sanitize(company.countryCode) || 'n/a'}\n` +
            `  Active: ${company.isActive}\n` +
            `  Roles: ${roleList}`
          );
        }
        case 'quotation': {
          const qt = await this.prisma.salesQuotation.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              quotationNo: true,
              status: true,
              requesterCompanyName: true,
              totalAmount: true,
              currencyCode: true,
              validUntil: true,
            },
          });
          if (!qt) return null;
          return (
            `Current page — Quotation ${sanitize(qt.quotationNo)}:\n` +
            `  Customer: ${sanitize(qt.requesterCompanyName)}\n` +
            `  Status: ${sanitize(qt.status)}\n` +
            `  Total: ${sanitize(qt.totalAmount)} ${sanitize(qt.currencyCode)}\n` +
            (qt.validUntil ? `  Valid until: ${sanitize(qt.validUntil)}` : '')
          );
        }
        case 'claim': {
          const claim = await this.prisma.claim.findFirst({
            where: { id: ctx.entityId, tenantId },
            select: {
              claimNo: true,
              status: true,
              clientCompanyName: true,
              claimType: true,
              resolutionNote: true,
            },
          });
          if (!claim) return null;
          return (
            `Current page — Claim ${sanitize(claim.claimNo)}:\n` +
            `  Company: ${sanitize(claim.clientCompanyName)}\n` +
            `  Type: ${sanitize(claim.claimType)}\n` +
            `  Status: ${sanitize(claim.status)}\n` +
            (claim.resolutionNote
              ? `  Resolution note: ${sanitize(claim.resolutionNote)}`
              : '')
          );
        }
        default: {
          // Exhaustiveness check — TypeScript will error if EntityContextType gains a new member
          const _exhaustive: never = ctx.entityType;
          this.logger.warn(`Unknown entityType: ${String(_exhaustive)}`);
          return null;
        }
      }
    } catch (err) {
      this.logger.warn(
        `Entity context lookup failed (${ctx.entityType} ${ctx.entityId}): ${errMsg(err)}`,
      );
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Business context from entity refs in the question text (SO-001, PO-001, etc.)
  // Batches queries per entity type to avoid N+1. Skips IDs already loaded.
  // ---------------------------------------------------------------------------

  private async fetchBusinessContextFromRefs(
    question: string,
    tenantId: string,
    alreadyLoaded: Set<string>,
    permissions: string[] | undefined,
  ): Promise<string | null> {
    if (!this.prisma) return null;

    const matches = [...question.matchAll(/(SO|PO|RFQ|SH)-\d+/gi)];
    if (matches.length === 0) {
      return this.fetchCompanyContext(question, tenantId, permissions);
    }

    // Bucket refs by type for batched queries — but only for entity types the
    // actor may read (BUG-143: default-deny; an ungated ref like "SO-2026-0001"
    // previously leaked customer/amount/responsible).
    const soRefs: string[] = [];
    const poRefs: string[] = [];
    const rfqRefs: string[] = [];
    const shRefs: string[] = [];

    for (const match of matches) {
      const ref = match[0].toUpperCase();
      const prefix = match[1]!.toUpperCase();
      if (prefix === 'SO' && canRead(permissions, 'salesOrder')) soRefs.push(ref);
      else if (prefix === 'PO' && canRead(permissions, 'purchaseOrder')) poRefs.push(ref);
      else if (prefix === 'RFQ' && canRead(permissions, 'rfq')) rfqRefs.push(ref);
      else if (prefix === 'SH' && canRead(permissions, 'shipment')) shRefs.push(ref);
    }

    const parts: string[] = [];

    // Batch fetch Sales Orders
    if (soRefs.length > 0) {
      try {
        const orders = await this.prisma.salesOrder.findMany({
          where: { orderNo: { in: soRefs }, tenantId },
          select: {
            id: true,
            orderNo: true,
            status: true,
            customerCompanyName: true,
            totalAmount: true,
            currencyCode: true,
            ...salesOrderPromiseFields,
            responsibleUserName: true,
            nextAction: true,
          },
        });
        for (const order of orders) {
          if (alreadyLoaded.has(order.id)) continue;
          const promisedDate = effectivePromisedDate(order);
          parts.push(
            `Sales Order ${sanitize(order.orderNo)}:\n` +
              `  Customer: ${sanitize(order.customerCompanyName)}\n` +
              `  Status: ${sanitize(order.status)}\n` +
              `  Total: ${sanitize(order.totalAmount)} ${sanitize(order.currencyCode)}\n` +
              (promisedDate
                ? `  Promised delivery: ${promisedDate}\n`
                : '') +
              `  Responsible: ${sanitize(order.responsibleUserName)}\n` +
              (order.nextAction
                ? `  Next action: ${sanitize(order.nextAction)}`
                : ''),
          );
        }
      } catch (err) {
        this.logger.warn(`SO batch fetch failed: ${errMsg(err)}`);
      }
    }

    // Batch fetch Purchase Orders
    if (poRefs.length > 0) {
      try {
        const pos = await this.prisma.procPurchaseOrder.findMany({
          where: { poNo: { in: poRefs }, tenantId },
          select: {
            id: true,
            poNo: true,
            status: true,
            supplierCompanyName: true,
            totalAmount: true,
            etaDate: true,
            responsibleUser: true,
            nextAction: true,
            linkedOrderNo: true,
          },
        });
        for (const po of pos) {
          if (alreadyLoaded.has(po.id)) continue;
          parts.push(
            `Purchase Order ${sanitize(po.poNo)}:\n` +
              `  Supplier: ${sanitize(po.supplierCompanyName)}\n` +
              `  Status: ${sanitize(po.status)}\n` +
              `  Total: ${sanitize(po.totalAmount)}\n` +
              (po.etaDate ? `  ETA: ${po.etaDate}\n` : '') +
              (po.linkedOrderNo
                ? `  Linked SO: ${sanitize(po.linkedOrderNo)}\n`
                : '') +
              `  Responsible: ${sanitize(po.responsibleUser)}\n` +
              (po.nextAction
                ? `  Next action: ${sanitize(po.nextAction)}`
                : ''),
          );
        }
      } catch (err) {
        this.logger.warn(`PO batch fetch failed: ${errMsg(err)}`);
      }
    }

    // Batch fetch RFQs
    if (rfqRefs.length > 0) {
      try {
        const rfqs = await this.prisma.salesRfq.findMany({
          where: { rfqNo: { in: rfqRefs }, tenantId },
          select: {
            id: true,
            rfqNo: true,
            status: true,
            requesterCompanyName: true,
            responsibleUserName: true,
            receivedAt: true,
            targetResponseAt: true,
            nextAction: true,
          },
        });
        for (const rfq of rfqs) {
          if (alreadyLoaded.has(rfq.id)) continue;
          parts.push(
            `RFQ ${sanitize(rfq.rfqNo)}:\n` +
              `  Requester: ${sanitize(rfq.requesterCompanyName)}\n` +
              `  Status: ${sanitize(rfq.status)}\n` +
              `  Received: ${rfq.receivedAt.toISOString().slice(0, 10)}\n` +
              (rfq.targetResponseAt
                ? `  Target response: ${rfq.targetResponseAt.toISOString().slice(0, 10)}\n`
                : '') +
              `  Responsible: ${sanitize(rfq.responsibleUserName)}\n` +
              (rfq.nextAction
                ? `  Next action: ${sanitize(rfq.nextAction)}`
                : ''),
          );
        }
      } catch (err) {
        this.logger.warn(`RFQ batch fetch failed: ${errMsg(err)}`);
      }
    }

    // Batch fetch Shipments
    if (shRefs.length > 0) {
      try {
        const shipments = await this.prisma.logShipment.findMany({
          where: { shipmentNo: { in: shRefs }, tenantId },
          select: {
            id: true,
            shipmentNo: true,
            status: true,
            routeLabel: true,
            carrierName: true,
            etaDate: true,
            linkedSalesOrderNo: true,
            linkedPurchaseOrderNo: true,
            nextAction: true,
          },
        });
        for (const shipment of shipments) {
          if (alreadyLoaded.has(shipment.id)) continue;
          parts.push(
            `Shipment ${sanitize(shipment.shipmentNo)}:\n` +
              `  Route: ${sanitize(shipment.routeLabel)}\n` +
              `  Status: ${sanitize(shipment.status)}\n` +
              `  Carrier: ${sanitize(shipment.carrierName)}\n` +
              (shipment.etaDate ? `  ETA: ${shipment.etaDate}\n` : '') +
              (shipment.linkedSalesOrderNo
                ? `  Linked SO: ${sanitize(shipment.linkedSalesOrderNo)}\n`
                : '') +
              (shipment.linkedPurchaseOrderNo
                ? `  Linked PO: ${sanitize(shipment.linkedPurchaseOrderNo)}\n`
                : '') +
              (shipment.nextAction
                ? `  Next action: ${sanitize(shipment.nextAction)}`
                : ''),
          );
        }
      } catch (err) {
        this.logger.warn(`Shipment batch fetch failed: ${errMsg(err)}`);
      }
    }

    return parts.length > 0 ? parts.join('\n\n') : null;
  }

  // ---------------------------------------------------------------------------
  // Company name context — only when no entity refs in question.
  // Scoped to tenant; all companies within a tenant are visible to all users
  // (tenant-level isolation model, not department-level).
  // ---------------------------------------------------------------------------

  private async fetchCompanyContext(
    question: string,
    tenantId: string,
    permissions: string[] | undefined,
  ): Promise<string | null> {
    if (!this.prisma) return null;
    if (!canRead(permissions, 'company')) return null; // BUG-143

    const cleanedQuestion = question.replace(/(SO|PO|RFQ|SH)-\d+/gi, '').trim();
    if (cleanedQuestion.length < 3) return null;

    try {
      const companies = await this.prisma.crmCompany.findMany({
        where: {
          tenantId,
          OR: [
            { displayName: { contains: cleanedQuestion, mode: 'insensitive' } },
            { legalName: { contains: cleanedQuestion, mode: 'insensitive' } },
          ],
        },
        select: {
          displayName: true,
          legalName: true,
          countryCode: true,
          isActive: true,
          roles: { select: { roleType: true } },
        },
        take: 3,
      });

      if (companies.length === 0) return null;

      return companies
        .map((company) => {
          const roleList =
            company.roles.map((r) => sanitize(r.roleType)).join(', ') || 'none';
          return (
            `Company: ${sanitize(company.displayName)} (${sanitize(company.legalName)})\n` +
            `  Country: ${sanitize(company.countryCode) || 'n/a'}\n` +
            `  Active: ${company.isActive}\n` +
            `  Roles: ${roleList}`
          );
        })
        .join('\n\n');
    } catch (err) {
      this.logger.warn(`Company name lookup failed: ${errMsg(err)}`);
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Interaction logging (fire-and-forget)
  // ---------------------------------------------------------------------------

  private async logInteraction(params: {
    tenantId: string;
    userId: string;
    lang: string;
    question: string;
    answer: string;
    sourceType: string;
    tokensUsed?: number;
    durationMs: number;
  }): Promise<void> {
    if (!this.prisma?.connectionEnabled) return;
    await this.prisma.aiInteractionLog.create({
      data: {
        tenantId: params.tenantId,
        userId: params.userId,
        source: 'help',
        lang: params.lang,
        question: params.question.slice(0, 500),
        answer: params.answer.slice(0, 1000),
        sourceType: params.sourceType,
        tokensUsed: params.tokensUsed,
        durationMs: params.durationMs,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Prompt builders
  // ---------------------------------------------------------------------------

  private buildSystemPrompt(lang: string, hasBusinessData: boolean): string {
    const langInstructions: Record<string, string> = {
      ru: 'CRITICAL RULE: You MUST respond in Russian (русский язык) regardless of the language of the documentation context. Every word of your answer must be in Russian.',
      en: 'CRITICAL RULE: You MUST respond in English regardless of the language of the documentation context.',
      he: 'CRITICAL RULE: You MUST respond in Hebrew (עברית) regardless of the language of the documentation context. Every word of your answer must be in Hebrew.',
    };
    const langInstruction = langInstructions[lang] ?? langInstructions['ru']!;

    // BUG-112 — added explicit anti-capitulation instruction. The earlier
    // prompt let the LLM produce "обратитесь к вашему руководству" answers
    // when context didn't directly match. Now: extract whatever's useful from
    // the chunks, and if truly nothing applies, escalate to /app/support
    // (an actual workflow inside the product) instead of generic "ask your
    // manager".
    const antiCapitulation =
      `If the context only partially matches the question, share what you can find from it ` +
      `(even adjacent topics) and clearly mark which parts are inferred vs. directly stated. ` +
      `NEVER tell the user "обратитесь к руководству" / "ask your management" — that is unhelpful. ` +
      `If you cannot answer at all, end with a short note suggesting they open a ticket at [/app/support](/app/support).`;

    if (hasBusinessData) {
      return `${langInstruction}

You are an expert assistant for Toplegen, a B2B trade operations platform.
You have access to two information sources:
1. Documentation — general system knowledge
2. Business data — specific records from the user's company (orders, clients, etc.)
Use both sources to give a precise answer. Clearly indicate when citing specific business records.
${antiCapitulation}
Format your answer clearly. Use numbered steps when describing a process.
When mentioning an internal page path like /app/companies, always format it as a markdown link: [/app/companies](/app/companies).`;
    }

    return `${langInstruction}

You are an expert assistant for Toplegen, a B2B trade operations platform.
Answer questions based on the provided documentation context.
${antiCapitulation}
Format your answer clearly. Use numbered steps when describing a process.
When mentioning an internal page path like /app/companies, always format it as a markdown link: [/app/companies](/app/companies).`;
  }

  private noResultMessage(lang: string): string {
    // BUG-112 — replaced "обратись в поддержку" (vague) with a concrete
    // [/app/support](/app/support) link that opens an actual ticket flow.
    const messages: Record<string, string> = {
      ru: 'Не нашёл информацию по этому вопросу в документации. Попробуйте переформулировать или [создайте тикет в поддержку](/app/support).',
      en: 'Could not find information about this in the documentation. Try rephrasing your question or [open a support ticket](/app/support).',
      he: 'לא מצאתי מידע על כך בתיעוד. נסה לנסח מחדש את השאלה או [פתח פנייה לתמיכה](/app/support).',
    };
    return messages[lang] ?? messages['ru']!;
  }

  // BUG-112 — soft fallback: when no chunk clears the confidence threshold but
  // we do have some low-score matches, show them as "you might want to read"
  // links instead of capitulating. The user can open the closest topic and
  // judge for themselves; if none fit, the support CTA is right there.
  private softFallbackMessage(
    lang: string,
    suggestions: Array<{ chunk: HelpChunk; score: number }>,
  ): string {
    const intro: Record<string, string> = {
      ru: 'Точного ответа в документации нет. Возможно, вам помогут эти близкие темы:',
      en: 'No exact answer in the documentation. These adjacent topics might help:',
      he: 'אין תשובה מדויקת בתיעוד. הנושאים הקרובים הבאים עשויים לעזור:',
    };
    const supportCta: Record<string, string> = {
      ru: 'Если ни один не подходит — [создайте тикет в поддержку](/app/support).',
      en: 'If none of these fit, [open a support ticket](/app/support).',
      he: 'אם אף אחד לא מתאים — [פתח פנייה לתמיכה](/app/support).',
    };
    const bullets = suggestions
      .map(
        (s) =>
          `- **${s.chunk.title}**${s.chunk.subtitle ? ` — ${s.chunk.subtitle}` : ''}`,
      )
      .join('\n');
    const introLine = intro[lang] ?? intro['ru']!;
    const ctaLine = supportCta[lang] ?? supportCta['ru']!;
    return `${introLine}\n\n${bullets}\n\n${ctaLine}`;
  }

  private fallbackAnswer(question: string, lang: string): HelpAskResponse {
    const messages: Record<string, string> = {
      ru: `Справочная система временно недоступна. Ваш вопрос: "${question}". Обратитесь к документации или поддержке.`,
      en: `Help system is temporarily unavailable. Your question: "${question}". Please refer to the documentation or contact support.`,
      he: `מערכת העזרה אינה זמינה כרגע. שאלתך: "${question}". אנא עיין בתיעוד.`,
    };
    return {
      answer: messages[lang] ?? messages['ru']!,
      sources: [],
      fallback: true,
    };
  }

  async summarizeEntity(
    ctx: EntityContext,
    lang: string,
    tenantId: string,
    permissions: string[] | undefined,
  ): Promise<{ summary: string }> {
    if (!this.aiProvider || !this.prisma) return { summary: '' };

    // BUG-143: gate by the actor's module read permission (default-deny).
    const entityText = await this.fetchEntityById(ctx, tenantId, permissions);
    if (!entityText) return { summary: '' };

    const langNote =
      lang === 'he' ? 'in Hebrew' : lang === 'en' ? 'in English' : 'in Russian';

    try {
      const result = await this.aiProvider.chat(
        [
          {
            role: 'user',
            content:
              `Based on the following entity data, write a concise 1-2 sentence status summary ${langNote}. ` +
              `Focus on the current status, key figures, and the next action if present. ` +
              `Use only the requested language; preserve identifiers and proper names exactly, and never introduce Chinese or CJK characters unless they occur in the source data. ` +
              `Be factual and brief — no preamble, no "The entity shows..." framing.\n\n${entityText}`,
          },
        ],
        { temperature: 0.2, maxTokens: 150 },
      );
      const summary = result.content.trim();
      if (CJK_TEXT.test(summary) && !CJK_TEXT.test(entityText)) {
        this.logger.warn(
          `Entity summarizer returned an unexpected CJK script for ${ctx.entityType}/${ctx.entityId}; suppressing the summary`,
        );
        return { summary: '' };
      }
      return { summary };
    } catch (err) {
      this.logger.warn(
        `Entity summarizer failed for ${ctx.entityType}/${ctx.entityId}: ${errMsg(err)}`,
      );
      return { summary: '' };
    }
  }

  getStatus() {
    return {
      chunksLoaded: this.chunks.length,
      buildAt: this.kbBuildAt || null,
      aiProviderConfigured: !!this.aiProvider,
      dbConnected: this.prisma?.connectionEnabled ?? false,
    };
  }
}

// ---------------------------------------------------------------------------
// Cosine similarity (pure, no dependencies)
// ---------------------------------------------------------------------------

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0,
    normA = 0,
    normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}
