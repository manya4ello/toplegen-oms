export type RiskLevel = 'low' | 'medium' | 'high';

export interface ActionParameter {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'enum';
  description: string;
  required: boolean;
  enumValues?: string[];
}

export interface ActionDef {
  name: string; // e.g. "quotation.create"
  description: string; // human-readable
  parameters: ActionParameter[];
  requiredPermissions: string[]; // e.g. ['quotation.manage']
  riskLevel: RiskLevel;
  requiresConfirmation: true; // always true in Phase 1
  targetUrl: string; // e.g. "/app/quotations/new"
  // Query params template: "/app/quotations/new?company={{companyName}}&product={{productName}}"
  urlTemplate?: string;
}

export interface ActionSuggestion {
  action: ActionDef;
  filledParams: Record<string, string | number | boolean>;
  suggestedUrl: string; // targetUrl with params filled in
  confidence: 'high' | 'medium' | 'low';
  explanation: string; // why this action was suggested
}

export interface NavigationSuggestion {
  targetUrl: string;
  screenDescription: string;
  confidence: 'high' | 'medium' | 'low';
  explanation: string;
}

export interface SuggestActionRequest {
  userMessage: string;
  lang?: string;
  context?: string; // current page pathname
}

export interface SuggestActionResponse {
  suggestion: ActionSuggestion | null;
  navigation: NavigationSuggestion | null;
  message: string; // human-readable explanation in requested lang
}
