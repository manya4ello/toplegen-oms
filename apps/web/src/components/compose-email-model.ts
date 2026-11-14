export interface ComposeEmailPayloadInput {
  recipient: string;
  subject: string;
  text: string;
  senderIdentityId: string;
  entityType?: string;
  entityId?: string;
  entityRef?: string;
}

export interface ComposeEmailPayload {
  recipient: string;
  subject: string;
  text: string;
  senderIdentityId: string;
  entityType?: string;
  entityId?: string;
  entityRef?: string;
}

export function buildComposeEmailPayload(input: ComposeEmailPayloadInput): ComposeEmailPayload {
  const entityType = input.entityType?.trim();
  const entityId = input.entityId?.trim();
  if (!!entityType !== !!entityId) {
    throw new Error('entityType and entityId must be supplied together');
  }

  const payload: ComposeEmailPayload = {
    recipient: input.recipient.trim(),
    subject: input.subject.trim(),
    text: input.text.trim(),
    senderIdentityId: input.senderIdentityId,
  };

  if (entityType && entityId) {
    payload.entityType = entityType;
    payload.entityId = entityId;
    const entityRef = input.entityRef?.trim();
    if (entityRef) payload.entityRef = entityRef;
  }

  return payload;
}
