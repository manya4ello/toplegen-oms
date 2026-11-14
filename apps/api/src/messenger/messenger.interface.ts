export interface IMessengerAdapter {
  platform: string;

  sendMessage(
    channelId: string,
    text: string,
    options?: { parseMode?: 'HTML' | 'Markdown' },
  ): Promise<void>;

  setWebhook(url: string, secretToken: string): Promise<void>;

  processWebhookUpdate(
    payload: unknown,
  ): Promise<IncomingMessengerMessage | null>;
}

export interface IncomingMessengerMessage {
  platform: string;
  connectorId: string;
  channelId: string;
  externalUpdateId: string;
  externalMessageId: string;
  externalSenderId: string | null;
  senderLanguageCode?: string | null;
  senderName: string;
  text: string;
  contentType: 'text' | 'photo' | 'voice' | 'document' | 'unsupported';
  contentMetadata?: MessengerContentMetadata | null;
  isCommand: boolean;
  command?: string;
  commandArgs?: string;
  receivedAt: string;
}

export interface MessengerContentMetadata {
  fileId: string;
  fileUniqueId: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
}
