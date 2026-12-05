export interface IEmailProvider {
  sendEmail(
    to: string,
    subject: string,
    bodyHtml: string,
    options?: {
      bodyText?: string;
      attachments?: Array<{ filename: string; contentBase64: string; mimeType: string }>;
    },
  ): Promise<{ messageId: string }>;
}
