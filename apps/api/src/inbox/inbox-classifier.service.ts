import { Injectable, Logger } from '@nestjs/common';
import { buildChatCompletionTuning } from '../ai/ai-chat-parameters';
import { AiClientFactory } from '../ai/ai-client.factory';

export type IntakeType = 'rfq' | 'question' | 'complaint' | 'payment_inquiry' | 'other';

export type ClassificationFailureCause = 'empty_input' | 'provider_error' | 'invalid_response';

export interface ClassificationSuccess {
  status: 'classified';
  intakeType: IntakeType;
  suggestedCompanyName: string | null;
  urgency: 'high' | 'normal' | 'low';
  failureCause: null;
}

export interface ClassificationFailure {
  status: 'failed';
  intakeType: null;
  suggestedCompanyName: null;
  urgency: null;
  failureCause: ClassificationFailureCause;
  failureMessage: string;
}

export type ClassificationResult = ClassificationSuccess | ClassificationFailure;

const SYSTEM_PROMPT = `You are a B2B trade operations assistant. Classify the incoming customer message and extract key info.

intakeType values:
- "rfq" — request for quotation, price inquiry, product availability request
- "question" — general question, how-to, info request (not price/availability)
- "complaint" — problem, claim, dissatisfaction, damage, dispute
- "payment_inquiry" — invoice, payment, balance, bank transfer question
- "other" — anything else

urgency values:
- "high" — urgent/ASAP/today/deadline, complaints, missing shipments
- "normal" — standard business request
- "low" — general info, not time-sensitive

suggestedCompanyName: extract the company/organization name if clearly mentioned, otherwise null.

Respond with valid JSON only:
{ "intakeType": "rfq", "suggestedCompanyName": "Acme Ltd" | null, "urgency": "normal" }`;

@Injectable()
export class InboxClassifierService {
  private readonly logger = new Logger(InboxClassifierService.name);

  constructor(private readonly aiFactory: AiClientFactory) {}

  async classify(text: string, sourceType: string): Promise<ClassificationResult> {
    if (!text?.trim()) {
      return this.failure('empty_input', 'Incoming message has no text to classify');
    }

    try {
      const { config, client: openai } = await this.aiFactory.getClientBundle('structured_extraction');
      const completion = await openai.chat.completions.create({
        model: config.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Source: ${sourceType}\n\nMessage:\n${text.slice(0, 2000)}` },
        ],
        ...buildChatCompletionTuning(config.model, 100, 0),
        response_format: { type: 'json_object' },
      });

      const raw = completion.choices[0]?.message?.content ?? '';
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return this.failure('invalid_response', 'Classifier returned malformed JSON');
      }

      const intakeTypes: IntakeType[] = ['rfq', 'question', 'complaint', 'payment_inquiry', 'other'];
      const urgencyValues = ['high', 'normal', 'low'] as const;
      if (
        !intakeTypes.includes(parsed.intakeType as IntakeType) ||
        !urgencyValues.includes(parsed.urgency as (typeof urgencyValues)[number]) ||
        !(parsed.suggestedCompanyName === null || typeof parsed.suggestedCompanyName === 'string')
      ) {
        return this.failure('invalid_response', 'Classifier response does not match the expected schema');
      }

      return {
        status: 'classified',
        intakeType: parsed.intakeType as IntakeType,
        suggestedCompanyName: parsed.suggestedCompanyName as string | null,
        urgency: parsed.urgency as 'high' | 'normal' | 'low',
        failureCause: null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Classification provider failed: ${message}`);
      return this.failure('provider_error', message);
    }
  }

  private failure(
    failureCause: ClassificationFailureCause,
    failureMessage: string,
  ): ClassificationFailure {
    return {
      status: 'failed',
      intakeType: null,
      suggestedCompanyName: null,
      urgency: null,
      failureCause,
      failureMessage,
    };
  }
}
