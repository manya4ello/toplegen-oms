import { Injectable, Logger } from '@nestjs/common';
import { generateText, stepCountIs, tool } from 'ai';
import { z } from 'zod';
import { AiClientFactory } from '../ai-client.factory';
import { isGpt6Luna } from '../ai-chat-parameters';
import { AiEmployeeService, type AiInterventionReason } from './ai-employee.service';
import { AgentAuditService } from './agent-audit.service';
import { OperationalSnapshotService } from './operational-snapshot.service';
import { SkillCatalogService } from './skill-catalog.service';
import { ToolCallValidatorService } from './tool-call-validator.service';
import { WikiService } from '../../wiki/wiki.service';
import { HelpService } from '../../help/help.service';
import type {
  AgentInvokeRequest,
  AgentInvokeResponse,
  AgentRiskLevel,
  DraftCard,
} from './agent.types';
import type { AuthUser } from '../../auth/auth.types';

const SKILL_TOOL_ENVELOPES: Record<AgentInvokeRequest['skillId'], readonly string[]> = {
  ask_anything: ['searchWiki', 'lookupCompany', 'getMyOpenTasks', 'getOpenRfqs', 'getOpenAlerts', 'getPendingApprovals', 'getRfqLines', 'getShipmentDetail'],
  email_to_rfq: ['lookupCompany', 'extractRfqDraft'],
  daily_digest: ['getMyOpenTasks', 'getOpenRfqs', 'getOpenAlerts', 'getPendingApprovals'],
  receivables_digest: ['getReceivables'],
  quotation_draft: ['getRfqLines', 'findProductsInCatalog', 'applyPricingRules', 'buildQuotationDraft'],
  claim_intake: ['classifyClaimType', 'extractClaimFields', 'lookupLinkedOrder', 'buildClaimDraft'],
  shipment_summary: ['getShipmentDetail', 'summarizeShipmentState'],
};

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly skillCatalog: SkillCatalogService,
    private readonly snapshotService: OperationalSnapshotService,
    private readonly toolValidator: ToolCallValidatorService,
    private readonly auditService: AgentAuditService,
    private readonly aiFactory: AiClientFactory,
    private readonly aiEmployees: AiEmployeeService,
    private readonly wikiService: WikiService,
    private readonly helpService: HelpService,
  ) {}

  async invokeSkill(request: AgentInvokeRequest, user: AuthUser): Promise<AgentInvokeResponse> {
    const startMs = Date.now();
    const lang = request.lang ?? 'en';

    const execution = await this.aiEmployees.resolveExecutionContext(request.aiEmployeeId, request.skillId, user);
    const principal = execution.principal;

    // 1. Skill access gate (permission trimming at skill level)
    const skill = this.skillCatalog.getById(request.skillId, principal.permissions);

    // 2. Context sufficiency gate — ask before calling LLM
    const sufficiency = this.skillCatalog.checkInputSufficiency(skill, request);
    if (!sufficiency.sufficient) {
      const auditId = await this.auditService.recordInvocation({
        principal,
        preparer: user,
        approverUserId: execution.approverUserId,
        aiEmployeeId: execution.aiEmployeeId,
        autonomyMode: execution.autonomyMode,
        skillId: request.skillId,
        inputSummary: this.buildUserContent(request, '').slice(0, 200),
        toolCallsAttempted: [],
        toolCallsExecuted: [],
        toolCallsBlocked: [],
        outputSummary: sufficiency.clarificationQuestion,
        riskLevel: 'read',
        providerCode: 'not_called',
        model: 'not_called',
        durationMs: Date.now() - startMs,
        outcome: 'needs_clarification',
        interventionReason: 'missing_automation',
      });
      return {
        message: sufficiency.clarificationQuestion,
        draftCards: [],
        auditId,
        needsClarification: true,
        clarificationQuestion: sufficiency.clarificationQuestion,
        execution: {
          aiEmployeeId: execution.aiEmployeeId,
          principalUserId: principal.id,
          preparerUserId: user.id,
          approverUserId: execution.approverUserId,
          autonomyMode: execution.autonomyMode,
          providerCode: 'not_called',
          model: 'not_called',
          outcome: 'needs_clarification',
        },
      };
    }

    // 3. Build permission-filtered operational snapshot
    const snapshot = await this.snapshotService.buildForSkill(request.skillId, request, principal);
    if (request.skillId === 'ask_anything' && request.userMessage) {
      const productHelp = this.helpService.searchProductDocs(request.userMessage, lang, 2);
      if (productHelp.length > 0) {
        snapshot.productHelp = productHelp.map(({ chunk }) => ({
          sourceFile: chunk.sourceFile,
          title: chunk.title,
          ...(chunk.subtitle ? { subtitle: chunk.subtitle } : {}),
          content: chunk.content,
        }));
      }
    }

    // 4. Build system prompt
    const systemPrompt = [
      this.skillCatalog.buildSystemPrompt(skill, lang),
      execution.instructions ? `Bounded AI employee instructions:\n${execution.instructions}` : null,
      `Execution principal: ${principal.displayName} (${principal.principalType ?? 'human'}). Autonomy: ${execution.autonomyMode}.`,
    ].filter(Boolean).join('\n\n');
    const snapshotJson = JSON.stringify(snapshot, null, 2);

    const userContent = this.buildUserContent(request, snapshotJson);

    // 5. Track tool calls for audit + draft card collection
    const toolCallsAttempted: string[] = [];
    const toolCallsExecuted: string[] = [];
    const toolCallsBlocked: string[] = [];
    const draftCards: DraftCard[] = [];
    let highestRisk: AgentRiskLevel = 'read';

    const updateRisk = (risk: AgentRiskLevel) => {
      const order: AgentRiskLevel[] = ['read', 'draft', 'modify', 'external'];
      if (order.indexOf(risk) > order.indexOf(highestRisk)) highestRisk = risk;
    };

    // 6. Define tools — each one validates permissions before executing
    const allowedTools = new Set(SKILL_TOOL_ENVELOPES[request.skillId]);
    const tools = this.buildTools(
      principal,
      draftCards,
      toolCallsAttempted,
      toolCallsExecuted,
      toolCallsBlocked,
      updateRisk,
      request,
      allowedTools,
    );

    // 7. Call LLM
    let resultText = '';
    let providerCode = 'not_called';
    let model = 'not_called';
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let estimatedCostUsd: number | null = null;
    let outcome: 'succeeded' | 'failed' | 'blocked' = 'succeeded';
    let interventionReason: AiInterventionReason | null = null;
    try {
      const runtime = await this.aiFactory.getLanguageModel(execution.providerTaskClass);
      providerCode = runtime.config.providerCode;
      model = runtime.config.model;
      if (!runtime.config.supportsTools && allowedTools.size > 0) {
        throw new Error('provider_tools_unsupported');
      }

      const result = await generateText({
        model: runtime.model,
        system: `${systemPrompt}\n\nOperational Snapshot (JSON — use as ground truth, do not invent data outside this):\n${snapshotJson}`,
        messages: [{ role: 'user', content: userContent }],
        tools,
        stopWhen: stepCountIs(6),
        ...(isGpt6Luna(model)
          ? { providerOptions: { openai: { reasoningEffort: 'none' } } }
          : { temperature: 0.1 }),
      });

      resultText = result.text?.trim() ?? '';
      inputTokens = result.usage.inputTokens;
      outputTokens = result.usage.outputTokens;
      estimatedCostUsd = this.aiFactory.estimateCost(runtime.config, inputTokens, outputTokens);
      if (!resultText) throw new Error('provider_malformed_output');
    } catch (err) {
      const rawCode = err instanceof Error ? err.message : 'provider_error';
      const safeCode = rawCode === 'provider_tools_unsupported' || rawCode === 'provider_malformed_output'
        ? rawCode
        : err instanceof Error
          ? err.name
          : 'provider_error';
      this.logger.error(`AgentService provider failure for skill ${request.skillId}: ${safeCode.slice(0, 80)}`);
      outcome = 'failed';
      interventionReason = safeCode === 'provider_tools_unsupported' ? 'product_failure' : 'poor_model_output';
      draftCards.splice(0, draftCards.length);
      resultText = lang === 'ru'
        ? 'Не удалось получить ответ от AI. Попробуйте позже.'
        : lang === 'he'
        ? 'לא ניתן לקבל תגובה מה-AI. נסה שוב.'
        : 'Could not get a response from AI. Please try again.';
    }

    if (toolCallsBlocked.length > 0) {
      outcome = 'blocked';
      interventionReason = 'insufficient_permissions';
      draftCards.splice(0, draftCards.length);
    }
    if (execution.autonomyMode === 'approval_required') {
      for (const card of draftCards) card.approvalRequired = true;
    }

    // 8. Write audit record
    const auditId = await this.auditService.recordInvocation({
      principal,
      preparer: user,
      approverUserId: execution.approverUserId,
      aiEmployeeId: execution.aiEmployeeId,
      autonomyMode: execution.autonomyMode,
      skillId: request.skillId,
      inputSummary: userContent.slice(0, 200),
      toolCallsAttempted,
      toolCallsExecuted,
      toolCallsBlocked,
      outputSummary: resultText,
      riskLevel: highestRisk,
      providerCode,
      model,
      durationMs: Date.now() - startMs,
      inputTokens,
      outputTokens,
      estimatedCostUsd,
      outcome,
      interventionReason,
    });

    return {
      message: resultText,
      draftCards,
      auditId,
      execution: {
        aiEmployeeId: execution.aiEmployeeId,
        principalUserId: principal.id,
        preparerUserId: user.id,
        approverUserId: execution.approverUserId,
        autonomyMode: execution.autonomyMode,
        providerCode,
        model,
        outcome,
      },
    };
  }

  private buildUserContent(request: AgentInvokeRequest, _snapshotJson: string): string {
    const parts: string[] = [];

    if (request.userMessage) {
      parts.push(`User message: ${request.userMessage}`);
    }

    if (request.emailThreadText) {
      parts.push(`Email / complaint text:\n---\n${request.emailThreadText}\n---`);
    }

    if (request.rfqId) {
      parts.push(`Target RFQ ID: ${request.rfqId}`);
    }

    if (request.shipmentId) {
      parts.push(`Shipment ID: ${request.shipmentId}`);
    }

    if (request.companyName) {
      parts.push(`Company name: ${request.companyName}`);
    }

    if (parts.length === 0) {
      parts.push('Please proceed with the skill task using the operational snapshot.');
    }

    return parts.join('\n\n');
  }

  private buildTools(
    user: AuthUser,
    draftCards: DraftCard[],
    attempted: string[],
    executed: string[],
    blocked: string[],
    updateRisk: (r: AgentRiskLevel) => void,
    request: AgentInvokeRequest,
    allowedTools: ReadonlySet<string>,
  ) {
    const validate = (toolName: string, args: Record<string, unknown>) => {
      attempted.push(toolName);
      const result = this.toolValidator.validate(toolName, args, user, { allowedTools });
      updateRisk(result.riskLevel);
      if (!result.allowed) {
        blocked.push(toolName);
        return { error: 'permission_denied', tool: toolName, reason: result.blockedReason };
      }
      executed.push(toolName);
      return null;
    };

    return {
      // ── Shared: company lookup ──────────────────────────────────────
      lookupCompany: tool({
        description: 'Find companies by partial name match.',
        inputSchema: z.object({ partialName: z.string().describe('Partial company name to search') }),
        execute: async ({ partialName }) => {
          const err = validate('lookupCompany', { partialName });
          if (err) return err;
          return this.snapshotService.lookupCompanies(partialName, user);
        },
      }),

      // ── Shared: wiki search (company knowledge base) ────────────────
      searchWiki: tool({
        description:
          'Search the company wiki / knowledge base for information about products, procedures, policies, suppliers, or any company-specific knowledge. Use this whenever the user asks a question that might be answered by documentation the company has uploaded (e.g. product specs, catalogs, internal policies, onboarding, FAQs). Returns up to 5 relevant snippets.',
        inputSchema: z.object({
          query: z.string().describe('Search query — keywords or phrase to find in wiki content'),
          locale: z.string().optional().describe('Optional language filter (en, ru, he)'),
        }),
        execute: async ({ query, locale }) => {
          const err = validate('searchWiki', { query });
          if (err) return err;
          const results = await this.wikiService.searchForAi(query, locale, 5);
          if (results.length === 0) {
            return { status: 'no_results', message: 'No wiki documents match this query.' };
          }
          return { status: 'ok', results };
        },
      }),

      // ── Skill 1: email → RFQ ─────────────────────────────────────
      extractRfqDraft: tool({
        description: 'Create an RFQ draft from extracted email data.',
        inputSchema: z.object({
          companyName: z.string().describe('Company name from email'),
          contactName: z.string().optional().describe('Contact person name if found'),
          contactEmail: z.string().optional().describe('Contact email if found'),
          lines: z.array(z.object({
            productName: z.string(),
            qty: z.number().positive().nullable().describe('Use null when the source has no exact quantity'),
            uom: z.string().default('pcs'),
            targetPrice: z.number().optional(),
          })).describe('Product lines extracted from email'),
        }),
        execute: async ({ companyName, contactName, contactEmail, lines }) => {
          const err = validate('extractRfqDraft', { companyName, lines });
          if (err) return err;

          const params = new URLSearchParams();
          params.set('company', companyName);
          if (contactName) params.set('contact', contactName);
          if (contactEmail) params.set('email', contactEmail);

          draftCards.push({
            riskLevel: 'draft',
            title: `Create RFQ for ${companyName}`,
            description: `${lines.length} product line(s) extracted. Review and confirm.`,
            confirmUrl: `/app/rfqs/new?${params.toString()}`,
            approvalRequired: false,
          });

          return { status: 'draft_ready', companyName, linesCount: lines.length, lines };
        },
      }),

      // ── Skill 2: daily digest ────────────────────────────────────
      getMyOpenTasks: tool({
        description: 'Get current user open/overdue tasks.',
        inputSchema: z.object({}),
        execute: async () => {
          const err = validate('getMyOpenTasks', {});
          if (err) return err;
          return { tasks: [] }; // snapshot already has myTasks — LLM uses snapshot
        },
      }),

      getOpenRfqs: tool({
        description: 'Get open RFQs assigned to me.',
        inputSchema: z.object({}),
        execute: async () => {
          const err = validate('getOpenRfqs', {});
          if (err) return err;
          return { rfqs: [] }; // snapshot already has openRfqs
        },
      }),

      getOpenAlerts: tool({
        description: 'Get open system alerts.',
        inputSchema: z.object({}),
        execute: async () => {
          const err = validate('getOpenAlerts', {});
          if (err) return err;
          return { alerts: [] }; // snapshot already has openAlerts
        },
      }),

      getPendingApprovals: tool({
        description: 'Get quotations pending approval.',
        inputSchema: z.object({}),
        execute: async () => {
          const err = validate('getPendingApprovals', {});
          if (err) return err;
          return { pendingApprovals: [] }; // snapshot already has this
        },
      }),

      getReceivables: tool({
        description:
          'Get the current permission-filtered receivables summary and priority collection queue.',
        inputSchema: z.object({}),
        execute: async () => {
          const err = validate('getReceivables', {});
          if (err) return err;
          return this.snapshotService.getReceivables(user);
        },
      }),

      // ── Skill 3: quotation draft ─────────────────────────────────
      getRfqLines: tool({
        description: 'Get the lines of an RFQ.',
        inputSchema: z.object({ rfqId: z.string() }),
        execute: async ({ rfqId }) => {
          const err = validate('getRfqLines', { rfqId });
          if (err) return err;
          return this.snapshotService.getRfqLines(rfqId, user);
        },
      }),

      findProductsInCatalog: tool({
        description: 'Find products in catalog by name.',
        inputSchema: z.object({
          queries: z.array(z.string()).describe('Product names to search for'),
        }),
        execute: async ({ queries }) => {
          const err = validate('findProductsInCatalog', { queries });
          if (err) return err;
          return queries.flatMap((q) => this.snapshotService.findProducts(q, user));
        },
      }),

      applyPricingRules: tool({
        description: 'Get suggested selling prices based on cost prices and pricing rules.',
        inputSchema: z.object({
          lines: z.array(z.object({
            productName: z.string(),
            costPrice: z.number(),
          })),
        }),
        execute: async ({ lines }) => {
          const err = validate('applyPricingRules', { lines });
          if (err) return err;
          const rules = await this.snapshotService.getPricingRules(user);
          const defaultMarkup = rules[0] ? parseFloat(rules[0].ruleValue) : 25;
          return lines.map((l) => ({
            productName: l.productName,
            costPrice: l.costPrice,
            sellingPrice: +(l.costPrice * (1 + defaultMarkup / 100)).toFixed(2),
            markupPct: defaultMarkup,
          }));
        },
      }),

      buildQuotationDraft: tool({
        description: 'Finalize a quotation draft and prepare confirm card.',
        inputSchema: z.object({
          rfqId: z.string(),
          lines: z.array(z.object({
            productName: z.string(),
            qty: z.number().positive().nullable().describe('Use null when the source has no exact quantity'),
            uom: z.string(),
            unitPrice: z.number(),
          })),
          totalAmount: z.number().optional(),
        }),
        execute: async ({ rfqId, lines, totalAmount }) => {
          const err = validate('buildQuotationDraft', { rfqId });
          if (err) return err;

          const sourceLines = await this.snapshotService.getRfqLines(rfqId, user);
          const completeSource = sourceLines.length === lines.length && sourceLines.length > 0
            && sourceLines.every(line => line.qty !== null);
          const calculated = lines.reduce<number | null>(
            (sum, line) => sum === null || line.qty === null ? null : sum + line.qty * line.unitPrice,
            0,
          );
          const total = completeSource && calculated !== null ? totalAmount ?? calculated : null;
          draftCards.push({
            riskLevel: 'draft',
            title: `Quotation draft ready for ${rfqId}`,
            description: total === null
              ? `${lines.length} line(s). Confirm quantities before calculating the total.`
              : `${lines.length} line(s), estimated total: $${total.toFixed(0)}`,
            confirmUrl: `/app/quotations/new?rfqId=${encodeURIComponent(rfqId)}`,
            approvalRequired: false,
          });

          return { status: 'draft_ready', rfqId, linesCount: lines.length, estimatedTotal: total };
        },
      }),

      // ── Skill 4: claim intake ─────────────────────────────────────
      classifyClaimType: tool({
        description: 'Classify the type and root cause of a complaint.',
        inputSchema: z.object({ text: z.string().describe('Complaint text') }),
        execute: async ({ text }) => {
          const err = validate('classifyClaimType', { text });
          if (err) return err;
          // LLM does the classification — this tool just validates permission
          return { status: 'classification_requested', textLength: text.length };
        },
      }),

      extractClaimFields: tool({
        description: 'Extract structured claim fields from complaint text.',
        inputSchema: z.object({
          claimType: z.enum(['from_customer', 'to_supplier']).describe('Direction of claim'),
          causeType: z.string().describe('Root cause type'),
          companyName: z.string().optional(),
          orderRef: z.string().optional().describe('Order number if mentioned'),
          claimAmount: z.number().optional(),
          notes: z.string().optional(),
        }),
        execute: async (fields) => {
          const err = validate('extractClaimFields', fields as Record<string, unknown>);
          if (err) return err;
          return { status: 'fields_extracted', ...fields };
        },
      }),

      lookupLinkedOrder: tool({
        description: 'Find a sales order or purchase order by reference number.',
        inputSchema: z.object({ orderRef: z.string().describe('Order number like SO-2026-0018') }),
        execute: async ({ orderRef }) => {
          const err = validate('lookupLinkedOrder', { orderRef });
          if (err) return err;
          return { orderRef, status: 'lookup_requested' };
        },
      }),

      buildClaimDraft: tool({
        description: 'Prepare a claim draft and confirm card.',
        inputSchema: z.object({
          claimType: z.enum(['from_customer', 'to_supplier']),
          causeType: z.string(),
          companyName: z.string().optional(),
          orderRef: z.string().optional(),
          claimAmount: z.number().optional(),
          notes: z.string().optional(),
        }),
        execute: async ({ claimType, causeType, companyName, orderRef, claimAmount, notes }) => {
          const err = validate('buildClaimDraft', { claimType });
          if (err) return err;

          const params = new URLSearchParams();
          params.set('type', claimType);
          params.set('cause', causeType);
          if (companyName) params.set('company', companyName);
          if (orderRef) params.set('orderRef', orderRef);
          if (claimAmount) params.set('amount', String(claimAmount));
          if (notes) params.set('notes', notes);

          draftCards.push({
            riskLevel: 'draft',
            title: `Claim draft: ${causeType}${companyName ? ` — ${companyName}` : ''}`,
            description: `Type: ${claimType}. ${orderRef ? `Order: ${orderRef}. ` : ''}${claimAmount ? `Amount: $${claimAmount}` : ''}`,
            confirmUrl: `/app/claims/new?${params.toString()}`,
            approvalRequired: false,
          });

          return { status: 'draft_ready', claimType, causeType, companyName, orderRef };
        },
      }),

      // ── Skill 5: shipment summary ──────────────────────────────────
      getShipmentDetail: tool({
        description: 'Get shipment details by ID or company name.',
        inputSchema: z.object({
          shipmentId: z.string().optional(),
          companyName: z.string().optional(),
        }),
        execute: async ({ shipmentId, companyName }) => {
          const err = validate('getShipmentDetail', { shipmentId, companyName });
          if (err) return err;
          // Data already in snapshot — this tool acknowledges the request
          return { status: 'data_in_snapshot', shipmentId, companyName };
        },
      }),

      summarizeShipmentState: tool({
        description: 'Confirm that the shipment summary has been generated.',
        inputSchema: z.object({
          shipmentNo: z.string(),
          status: z.string(),
          summary: z.string().describe('One-paragraph summary of the shipment state'),
        }),
        execute: async ({ shipmentNo, status, summary }) => {
          const err = validate('summarizeShipmentState', { shipmentNo });
          if (err) return err;
          return { shipmentNo, status, summary };
        },
      }),
    };
  }
}
