import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { buildChatCompletionTuning } from '../ai/ai-chat-parameters';
import type { AiChatMessage, AiChatResult, AiEmbeddingResult, IAiProvider } from './ai-provider.interface';

@Injectable()
export class OpenAiProvider implements IAiProvider {
  private readonly logger = new Logger(OpenAiProvider.name);
  private readonly client: OpenAI;
  private readonly model: string;

  constructor() {
    const apiKey = process.env.OPENAI_API_KEY!;
    this.client = new OpenAI({ apiKey });
    this.model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini';
  }

  async embed(text: string): Promise<AiEmbeddingResult> {
    const resp = await this.client.embeddings.create({
      model: 'text-embedding-3-small',
      input: text,
    });
    return { embedding: resp.data[0]!.embedding };
  }

  async chat(
    messages: AiChatMessage[],
    options?: { temperature?: number; maxTokens?: number },
  ): Promise<AiChatResult> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      messages,
      ...buildChatCompletionTuning(
        this.model,
        options?.maxTokens ?? 800,
        options?.temperature ?? 0.2,
      ),
    });
    const content = completion.choices[0]?.message?.content ?? '';
    return { content, tokensUsed: completion.usage?.total_tokens };
  }
}
