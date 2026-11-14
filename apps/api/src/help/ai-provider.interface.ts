export interface AiEmbeddingResult {
  embedding: number[];
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiChatResult {
  content: string;
  tokensUsed?: number;
}

export interface IAiProvider {
  embed(text: string): Promise<AiEmbeddingResult>;
  chat(
    messages: AiChatMessage[],
    options?: { temperature?: number; maxTokens?: number },
  ): Promise<AiChatResult>;
}

export const AI_PROVIDER = 'AI_PROVIDER';
