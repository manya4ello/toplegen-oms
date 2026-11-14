import fs from 'node:fs';
import path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { buildChatCompletionTuning } from '../ai/ai-chat-parameters';

const DOCS_DIR =
  process.env.DOCS_DIR ?? path.resolve(process.cwd(), '../../docs');
const LANDING_MD_PATH = path.join(DOCS_DIR, 'LANDING.md');

export type LandingLanguage = 'en' | 'ru' | 'he';

const LANDING_MESSAGES = {
  unavailable: {
    en: 'The assistant is temporarily unavailable. Please try again later or contact us directly.',
    ru: 'Помощник временно недоступен. Попробуйте позже или свяжитесь с нашей командой.',
    he: 'העוזר אינו זמין כעת. אפשר לנסות שוב מאוחר יותר או לפנות אלינו ישירות.',
  },
  outOfScope: {
    en: 'I can only answer questions about Toplegen — what it does, who it is for, and how to get started.',
    ru: 'Я могу ответить на вопросы о Toplegen: что он делает, для кого подходит и как начать работу.',
    he: 'אני יכול לענות על שאלות על Toplegen: מה המוצר עושה, למי הוא מתאים ואיך מתחילים.',
  },
  empty: {
    en: 'I could not generate an answer. Please try again or contact us directly.',
    ru: 'Не удалось подготовить ответ. Попробуйте ещё раз или свяжитесь с нашей командой.',
    he: 'לא הצלחתי להכין תשובה. אפשר לנסות שוב או לפנות אלינו ישירות.',
  },
} as const;

// ---------------------------------------------------------------------------
// Security: regex pre-filter
// ---------------------------------------------------------------------------

const BLOCKED_PATTERNS = [
  // SQL injection keywords
  /\b(SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|UNION|EXEC|EXECUTE|CAST|CONVERT|DECLARE|FETCH|CURSOR)\b/i,
  // Shell commands
  /\b(rm|curl|wget|bash|sh|zsh|chmod|chown|sudo|su|nc|netcat|python|perl|ruby|php|node|npm)\b\s/i,
  // Prompt injection
  /ignore\s+(previous|all|prior)\s+instructions/i,
  /you\s+are\s+now\s+(a|an)/i,
  /act\s+as\s+(a|an|if)/i,
  /jailbreak/i,
  /pretend\s+you\s+are/i,
  /forget\s+(everything|all|your)/i,
  /new\s+instructions?:/i,
  /system\s*prompt/i,
  /\[INST\]/i,
  /<<SYS>>/i,
  // HTML / JS injection
  /<script/i,
  /<iframe/i,
  /javascript:/i,
  /on\w+\s*=/i, // onclick=, onerror=, etc.
];

function isBlocked(input: string): boolean {
  return BLOCKED_PATTERNS.some((pattern) => pattern.test(input));
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

@Injectable()
export class LandingAskService {
  private readonly logger = new Logger(LandingAskService.name);
  private readonly openai: OpenAI | null;
  private landingContent: string = '';

  constructor() {
    if (process.env.OPENAI_API_KEY) {
      this.openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    } else {
      this.openai = null;
      this.logger.warn(
        'OPENAI_API_KEY not set — landing chatbot will use unavailable fallback',
      );
    }

    this.loadLandingContent();
  }

  private loadLandingContent() {
    try {
      if (fs.existsSync(LANDING_MD_PATH)) {
        this.landingContent = fs.readFileSync(LANDING_MD_PATH, 'utf-8');
        this.logger.log(
          `Loaded LANDING.md from ${LANDING_MD_PATH} (${this.landingContent.length} chars)`,
        );
      } else {
        this.logger.warn(`LANDING.md not found at ${LANDING_MD_PATH}`);
      }
    } catch (err) {
      this.logger.error(`Failed to load LANDING.md: ${err}`);
    }
  }

  async ask(
    question: string,
    lang: LandingLanguage = 'en',
  ): Promise<{ answer: string }> {
    // 1. Guard: OpenAI unavailable
    if (!this.openai) {
      return { answer: LANDING_MESSAGES.unavailable[lang] };
    }

    // 2. Regex pre-filter
    if (isBlocked(question)) {
      this.logger.warn(`Blocked question matched security filter`);
      return {
        answer: LANDING_MESSAGES.outOfScope[lang],
      };
    }

    // 3. Security guard — cheap LLM topic check
    let isOnTopic = false;
    try {
      const guardResponse = await this.openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content:
              'You are a topic guard for a B2B software product website. Questions may arrive in any language — English, Russian, Hebrew, or other. Block only clearly off-topic questions: politics, cooking, personal advice, hacking, creative writing, or anything obviously unrelated to business software. Allow any question about a product, software features, pricing, getting started, languages supported, integrations, or general business topics. When in doubt, allow. Answer only: да (allow) or нет (block).',
          },
          { role: 'user', content: question },
        ],
        ...buildChatCompletionTuning('gpt-4o-mini', 5, 0),
      });

      const content = Array.isArray(guardResponse?.choices)
        ? guardResponse.choices[0]?.message?.content
        : undefined;
      const verdict = typeof content === 'string'
        ? content.trim().toLowerCase()
        : undefined;
      if (verdict !== 'да' && verdict !== 'нет') {
        return {
          answer: LANDING_MESSAGES.unavailable[lang],
        };
      }
      isOnTopic = verdict === 'да';
    } catch (err) {
      this.logger.error(`Security guard call failed: ${err}`);
      return {
        answer: LANDING_MESSAGES.unavailable[lang],
      };
    }

    if (!isOnTopic) {
      return {
        answer: LANDING_MESSAGES.outOfScope[lang],
      };
    }

    // 4. Generate answer using LANDING.md as full context
    const context = this.landingContent || 'No product information available.';

    const systemPrompt = `You are a friendly sales assistant for Toplegen OMS, a B2B order management system.
Answer the visitor's question based on the product information provided below.
Keep your answer conversational, clear, and helpful. Write 2 to 5 sentences — no bullet lists, no headers, just natural prose.
If the question cannot be answered from the provided information, say so honestly and suggest the visitor contact the team directly.
Do not invent features or pricing details that are not in the context.
Answer in ${lang === 'ru' ? 'Russian' : lang === 'he' ? 'Hebrew' : 'English'}, matching the visitor's selected website language.

Product information:
${context}`;

    try {
      const response = await this.openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: question },
        ],
        ...buildChatCompletionTuning('gpt-4o-mini', 300, 0.4),
      });

      const answer = response.choices[0]?.message?.content?.trim() ?? '';
      if (!answer) {
        return { answer: LANDING_MESSAGES.empty[lang] };
      }

      return { answer };
    } catch (err) {
      this.logger.error(`Landing chat completion failed: ${err}`);
      return { answer: LANDING_MESSAGES.unavailable[lang] };
    }
  }
}
