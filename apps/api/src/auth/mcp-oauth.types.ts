export interface McpClientRegistrationInput {
  application_type?: 'native' | 'web';
  client_name?: string;
  redirect_uris?: string[];
  token_endpoint_auth_method?: string;
  grant_types?: string[];
  response_types?: string[];
}

export interface McpAuthorizationInput {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
  scope?: string;
  state?: string;
}

export interface McpAuthorizationDecisionInput extends McpAuthorizationInput {
  approved?: boolean;
}

export interface McpTokenInput {
  grant_type?: string;
  client_id?: string;
  code?: string;
  redirect_uri?: string;
  code_verifier?: string;
  refresh_token?: string;
  resource?: string;
}

export interface McpRevocationInput {
  token?: string;
  client_id?: string;
}
