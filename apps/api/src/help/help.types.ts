export interface HelpChunk {
  id: string;
  sourceFile: string;
  lang: string;
  title: string;
  subtitle: string;
  content: string;
  embedding: number[];
}

export interface KnowledgeBase {
  buildAt: string;
  model: string;
  sourceFingerprint: string;
  chunks: HelpChunk[];
}

export type EntityContextType =
  | 'salesOrder'
  | 'purchaseOrder'
  | 'rfq'
  | 'shipment'
  | 'company'
  | 'quotation'
  | 'claim';

export interface EntityContext {
  entityType: EntityContextType;
  entityId: string; // UUID from URL
}

export interface HelpAskRequest {
  question: string;
  lang?: string; // 'ru' | 'en' | 'he' — response language, default 'ru'
  entityContext?: EntityContext; // current page entity, pre-loaded even if not mentioned in question
}

export interface HelpAskResponse {
  answer: string;
  sources: Array<{ title: string; subtitle: string }>;
  fallback?: boolean; // true if KB was not available
  sourceType?: 'docs' | 'data' | 'both'; // which information sources were used
}
