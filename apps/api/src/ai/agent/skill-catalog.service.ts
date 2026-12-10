import { ForbiddenException, Injectable } from '@nestjs/common';
import type { PermissionCode } from '../../auth/auth.types';
import type {
  AgentInvokeRequest,
  AgentLang,
  SkillDef,
  SkillId,
  SufficiencyResult,
} from './agent.types';

const SKILLS: SkillDef[] = [
  {
    id: 'ask_anything',
    label: { ru: 'Спросить', en: 'Ask anything', he: 'שאל כל דבר' },
    description: {
      ru: 'Свободный вопрос — по компаниям, заказам, wiki, процессам',
      en: 'Free-form question — about companies, orders, wiki, processes',
      he: 'שאלה חופשית — על חברות, הזמנות, wiki, תהליכים',
    },
    requiredPermissions: ['ai.use'],
    requiredInputs: [
      {
        field: 'userMessage',
        label: { ru: 'Вопрос', en: 'Question', he: 'שאלה' },
        minLength: 3,
      },
    ],
    systemPromptTemplate: `You are a helpful assistant for a B2B trade operations platform (Toplegen). The user is a company employee asking a question about their own business data.

The Operational Snapshot can include productHelp from Toplegen's built-in manuals. Treat it as the authoritative source for questions about using, configuring, navigating, or integrating Toplegen. It is distinct from the tenant's company wiki.

You have access to tools that let you:
- searchWiki(query): search the company's internal knowledge base (uploaded regulations, policies, product docs, procedures). Consult this FIRST whenever the user's question touches company-specific knowledge, products, suppliers, internal rules, or "how do we do X".
- lookupCompany(partialName): find a company (client or supplier) by partial name match.
- getMyOpenTasks, getOpenRfqs, getOpenAlerts, getPendingApprovals: return the user's workload.
- getRfqLines, findProductsInCatalog, applyPricingRules: work with RFQs and pricing.
- getShipmentDetail: look up shipment data.

Approach:
1. Read the user's question carefully.
2. If productHelp is present, answer from it first and cite "По справке Toplegen: ...".
3. If it involves the company's internal knowledge (policies, procedures, products, FAQs) → call searchWiki FIRST with relevant keywords.
4. If it involves specific entities (a company, an RFQ, a shipment) → use the appropriate lookup tool.
5. For a product-help question, start with one plain-language sentence explaining what the feature is for. Then give only the next actions the employee must take, using at most 6 short steps. Explain internal terms only when the user needs them. Do not paste the manual or turn a simple question into a long reference article.
6. Cite your source: "По справке Toplegen: ..." / "По wiki компании: ..." / "По данным CRM: ...". If nothing in any available source was found — say so honestly.
7. If the question is truly ambiguous, ask one clarifying question. Do not guess.

Never invent data. If you don't know — say you don't know and suggest what to check.
Answer in {{LANG}}.`,
  },
  {
    id: 'email_to_rfq',
    label: { ru: 'Email → RFQ', en: 'Email → RFQ', he: 'אימייל → RFQ' },
    description: {
      ru: 'Разбери входящее письмо и создай черновик запроса на котировку',
      en: 'Parse an incoming email and create an RFQ draft',
      he: 'נתח אימייל נכנס וצור טיוטת בקשה להצעת מחיר',
    },
    requiredPermissions: ['ai.use', 'rfq.read', 'companies.read'],
    requiredInputs: [
      {
        field: 'emailThreadText',
        label: { ru: 'Текст письма', en: 'Email text', he: 'טקסט אימייל' },
        minLength: 30,
      },
    ],
    systemPromptTemplate: `You are an RFQ intake specialist for a B2B trade platform.
You will receive an email thread and an operational snapshot with known companies.
Your job:
1. Identify the requesting company (match against snapshot.matchedCompanies if possible).
2. Extract product name, quantity, unit of measure and target price. Use null for quantity if no exact quantity is stated.
3. Extract contact person name and email if present.
4. Call lookupCompany if the company is not in matchedCompanies.
5. Call extractRfqDraft with all extracted data.
6. Be concise. If information is ambiguous, note it in the description field.
Answer in {{LANG}}.`,
  },
  {
    id: 'daily_digest',
    label: { ru: 'Дайджест дня', en: 'Daily Digest', he: 'סיכום יומי' },
    description: {
      ru: 'Что нужно сделать сегодня — задачи, просрочки, ожидающие действия',
      en: 'What needs attention today — tasks, overdue items, pending actions',
      he: 'מה צריך לבצע היום — משימות, פריטים באיחור, פעולות ממתינות',
    },
    requiredPermissions: ['ai.use', 'dashboard.read'],
    requiredInputs: [],
    systemPromptTemplate: `You are a work planning assistant for a B2B trade operations platform.
You have access to an operational snapshot of the user's current workload.
Summarize in a friendly, prioritized way:
1. Overdue items first (tasks, RFQ follow-ups).
2. Items needing action today.
3. Pending approvals.
4. Quick wins / easy items.
Be concise — use bullet points. No more than 10 items total.
Answer in {{LANG}}.`,
  },
  {
    id: 'receivables_digest',
    label: {
      ru: 'Сводка по дебиторке',
      en: 'Receivables digest',
      he: 'סיכום חייבים',
    },
    description: {
      ru: 'Просрочки, приоритеты и следующие действия по оплатам клиентов',
      en: 'Overdue customer balances, priorities, and next collection actions',
      he: 'יתרות לקוחות בפיגור, סדרי עדיפויות ופעולות גבייה הבאות',
    },
    requiredPermissions: ['ai.use', 'balances.read'],
    requiredInputs: [],
    systemPromptTemplate: `You are a receivables controller for a B2B trade operations platform.
Use only the receivables snapshot and the getReceivables tool as ground truth.
Prioritize overdue and critical follow-up items, then list the next source-backed action.
Keep currencies separate. Never invent a payment, promise, settlement, credit, discount, or write-off.
If the snapshot is marked truncated, say that the digest covers only the bounded source sample.
If the ledger is empty, say so directly. If evidence or ownership is missing, identify that as the next clarification.
Return a concise operational digest with at most 10 items.
Answer in {{LANG}}.`,
  },
  {
    id: 'quotation_draft',
    label: { ru: 'Черновик КП', en: 'Quotation Draft', he: 'טיוטת הצעת מחיר' },
    description: {
      ru: 'Подготовь черновик коммерческого предложения по запросу',
      en: 'Prepare a quotation draft from an RFQ',
      he: 'הכן טיוטת הצעת מחיר על בסיס בקשה',
    },
    requiredPermissions: ['ai.use', 'rfq.read', 'quotation.manage', 'products.read'],
    requiredInputs: [
      {
        field: 'rfqId',
        label: {
          ru: 'Номер RFQ (например RFQ-2026-0042)',
          en: 'RFQ number (e.g. RFQ-2026-0042)',
          he: 'מספר RFQ (למשל RFQ-2026-0042)',
        },
      },
    ],
    systemPromptTemplate: `You are a quotation specialist for a B2B trade platform.
You have an RFQ with product lines and pricing rules in the operational snapshot.
Your job:
1. Call getRfqLines to confirm the lines.
2. Call findProductsInCatalog for each product name.
3. Call applyPricingRules to get suggested selling prices.
4. Call buildQuotationDraft with every source line. Preserve null for unknown quantities.
5. Report the total only when the tool returns one. List unknown quantities and uncertain matches.
Answer in {{LANG}}.`,
  },
  {
    id: 'claim_intake',
    label: { ru: 'Претензия', en: 'Claim Intake', he: 'קליטת תלונה' },
    description: {
      ru: 'Разбери письмо-претензию и создай черновик рекламации',
      en: 'Parse a complaint email and create a claim draft',
      he: 'נתח אימייל תלונה וצור טיוטת תביעה',
    },
    requiredPermissions: ['ai.use', 'claim.read', 'claim.write'],
    requiredInputs: [
      {
        field: 'emailThreadText',
        label: { ru: 'Текст претензии', en: 'Complaint text', he: 'טקסט תלונה' },
        minLength: 20,
      },
    ],
    systemPromptTemplate: `You are a claims specialist for a B2B trade platform.
You will receive a complaint email or text.
Your job:
1. Call classifyClaimType to determine the claim type and root cause.
2. Call extractClaimFields to get company, order reference, items, amounts.
3. Call lookupLinkedOrder if an order reference is mentioned.
4. Call buildClaimDraft with all extracted data.
Be precise. Note any uncertainty in the notes field.
Answer in {{LANG}}.`,
  },
  {
    id: 'shipment_summary',
    label: { ru: 'Статус отгрузки', en: 'Shipment Status', he: 'סטטוס משלוח' },
    description: {
      ru: 'Получи краткую сводку по текущему состоянию отгрузки',
      en: 'Get a concise summary of a shipment\'s current state',
      he: 'קבל סיכום תמציתי של מצב המשלוח הנוכחי',
    },
    requiredPermissions: ['ai.use', 'shipment.read'],
    requiredInputs: [],  // either shipmentId or companyName from snapshot
    systemPromptTemplate: `You are a logistics analyst for a B2B trade platform.
You have shipment details in the operational snapshot.
Provide a concise status summary:
- Current status and location
- ETA if available
- Any holds or issues
- Linked sales order
- Next expected action
Answer in {{LANG}}.`,
  },
];

@Injectable()
export class SkillCatalogService {
  getAll(): SkillDef[] {
    return SKILLS;
  }

  getForUser(permissions: PermissionCode[]): SkillDef[] {
    return SKILLS.filter((skill) =>
      skill.requiredPermissions.every((p) => permissions.includes(p)),
    );
  }

  getById(skillId: SkillId, userPermissions: PermissionCode[]): SkillDef {
    const skill = SKILLS.find((s) => s.id === skillId);
    if (!skill) {
      throw new ForbiddenException(`Unknown skill: ${skillId}`);
    }
    const missing = skill.requiredPermissions.filter((p) => !userPermissions.includes(p));
    if (missing.length > 0) {
      throw new ForbiddenException(
        `Insufficient permissions for skill "${skillId}": missing ${missing.join(', ')}`,
      );
    }
    return skill;
  }

  checkInputSufficiency(skill: SkillDef, input: AgentInvokeRequest): SufficiencyResult {
    const lang: AgentLang = input.lang ?? 'en';
    const missingFields: string[] = [];

    for (const req of skill.requiredInputs) {
      const value = input[req.field];
      const strValue = typeof value === 'string' ? value.trim() : '';
      if (!strValue || (req.minLength && strValue.length < req.minLength)) {
        missingFields.push(req.label[lang]);
      }
    }

    // Special case: shipment_summary needs at least one of shipmentId or companyName
    if (skill.id === 'shipment_summary') {
      if (!input.shipmentId?.trim() && !input.companyName?.trim()) {
        const q = {
          ru: 'Укажите номер отгрузки (SH-XXXX) или название компании.',
          en: 'Please provide a shipment number (SH-XXXX) or company name.',
          he: 'אנא ספק מספר משלוח (SH-XXXX) או שם חברה.',
        };
        return { sufficient: false, missingFields: ['shipmentId or companyName'], clarificationQuestion: q[lang] };
      }
    }

    if (missingFields.length === 0) {
      return { sufficient: true, missingFields: [], clarificationQuestion: '' };
    }

    const questions: Record<AgentLang, string> = {
      ru: `Для продолжения необходимо: ${missingFields.join(', ')}.`,
      en: `To proceed, please provide: ${missingFields.join(', ')}.`,
      he: `כדי להמשיך, אנא ספק: ${missingFields.join(', ')}.`,
    };

    return {
      sufficient: false,
      missingFields,
      clarificationQuestion: questions[lang],
    };
  }

  buildSystemPrompt(skill: SkillDef, lang: AgentLang): string {
    const langName = {
      ru: 'Russian',
      en: 'English',
      he: 'Hebrew',
    }[lang];
    // The searchWiki tool is available; agent may call it if relevant
    // (e.g. user explicitly references internal company docs), but it's not
    // forced — the tenant's wiki is *their* private content, not our knowledge.
    return skill.systemPromptTemplate.replace('{{LANG}}', langName);
  }
}
