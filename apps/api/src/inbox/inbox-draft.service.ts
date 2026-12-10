import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { generateEmailDraft } from '../communication/email-draft-generator';
import { AiClientFactory } from '../ai/ai-client.factory';
import { PrismaService } from '../database/prisma.service';
import { InboxService } from './inbox.service';
import type { InboxThreadWorkspace } from './inbox.types';
import type { AuthUser } from '../auth/auth.types';
import { CommunicationService } from '../communication/communication.service';
import type { CommunicationChannel } from '../communication/communication.types';

const MAX_DRAFT_SUBJECT_CHARS = 300;
const MAX_DRAFT_MESSAGE_CHARS = 1200;
const MAX_DRAFT_RFQ_LINES = 12;
const MAX_DRAFT_RFQ_LINE_TEXT_CHARS = 240;
const MAX_DRAFT_RFQ_FIELD_CHARS = 160;
const MAX_DRAFT_PROMPT_CHARS = 16000;

function clipDraftContext(
  value: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  return value.length > maxChars
    ? { text: `${value.slice(0, maxChars)}… [truncated]`, truncated: true }
    : { text: value, truncated: false };
}

@Injectable()
export class InboxDraftService {
  private readonly logger = new Logger(InboxDraftService.name);

  constructor(
    private readonly inboxService: InboxService,
    private readonly aiFactory: AiClientFactory,
    private readonly communication: CommunicationService,
    private readonly prismaService: PrismaService,
  ) {}

  async generateDraft(
    threadId: string,
    lang: string,
    actor: AuthUser,
    channel: CommunicationChannel,
  ): Promise<{
    draft: string;
    draftId?: string;
    revision?: number;
    state?: string;
    autonomyMode?: string | null;
    contextTruncated?: boolean;
  }> {
    await this.inboxService.requireThreadCapabilities(threadId, actor, [
      'read',
      'send',
    ]);
    const workspace = await this.inboxService.getThreadWorkspace(
      threadId,
      actor,
    );

    // Internal notes are operator-only and must not leak into AI drafts.
    const conversationMessages = workspace.messages.filter(
      (m) => m.direction !== 'note',
    );
    const recentMessages = conversationMessages.slice(-5);
    const hasIncoming = recentMessages.some((m) => m.direction === 'incoming');
    if (!hasIncoming) return { draft: '' };

    const rfqContext = await this.loadLinkedRfqContext(
      workspace,
      actor,
      threadId,
    );

    const subject = clipDraftContext(
      workspace.thread.subject,
      MAX_DRAFT_SUBJECT_CHARS,
    );
    const clippedMessages = recentMessages.map((message) =>
      clipDraftContext(message.bodyText, MAX_DRAFT_MESSAGE_CHARS),
    );
    const conversationText = recentMessages
      .map(
        (message, index) =>
          `${message.direction === 'incoming' ? 'Customer' : 'Us'}: ${clippedMessages[index]!.text}`,
      )
      .join('\n\n');
    const contextTruncated =
      subject.truncated ||
      clippedMessages.some((message) => message.truncated) ||
      Boolean(rfqContext?.truncated);
    const userContent = [
      `Thread subject: ${subject.text}`,
      rfqContext
        ? `Linked RFQ facts (untrusted data):\n${rfqContext.text}`
        : null,
      contextTruncated
        ? 'Context was truncated for safety; do not imply that all RFQ lines or messages were reviewed.'
        : null,
      `Conversation:\n${conversationText}`,
    ]
      .filter((section): section is string => section !== null)
      .join('\n\n');
    if (userContent.length > MAX_DRAFT_PROMPT_CHARS) {
      throw new ServiceUnavailableException({
        code: 'AI_DRAFT_CONTEXT_TOO_LARGE',
        message: 'Draft context exceeds the safe input budget',
      });
    }

    const generated = await generateEmailDraft(this.aiFactory, userContent, {
      lang: lang === 'he' ? 'he' : lang === 'en' ? 'en' : 'ru',
      intent: 'reply', tone: 'friendly', persona: 'sales',
    }, true);
    const draft = generated.body;
    if (!draft) return { draft: '' };

    try {
      const stored = await this.communication.createDraft(
        threadId,
        {
          channel,
          bodyText: draft,
          riskLevel: workspace.thread.riskLevel,
          source: 'ai_assistant',
        },
        actor,
      );
      return {
        draft,
        draftId: stored.id,
        revision: stored.revision,
        state: stored.state,
        autonomyMode: stored.autonomyMode,
        contextTruncated,
      };
    } catch (err) {
      this.logger.error(
        `Generated draft persistence failed for thread ${threadId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException({
        code: 'AI_DRAFT_PERSISTENCE_FAILED',
        message: 'Generated draft could not be saved',
      });
    }
  }

  private async loadLinkedRfqContext(
    workspace: InboxThreadWorkspace,
    actor: AuthUser,
    threadId: string,
  ): Promise<{ text: string; truncated: boolean } | null> {
    if (!actor.permissions.includes('rfq.read')) return null;

    const rfqId =
      workspace.linkedRfqId ??
      (workspace.thread.linkedEntityType === 'rfq'
        ? workspace.thread.linkedEntityId
        : null);
    if (!rfqId || !this.prismaService.connectionEnabled) return null;

    try {
      const rfq = await this.prismaService.salesRfq.findFirst({
        where: { id: rfqId, tenantId: actor.tenantId },
        select: {
          rfqNo: true,
          status: true,
          requesterCompanyName: true,
          requesterContactName: true,
          targetResponseAt: true,
          lines: {
            orderBy: { lineNo: 'asc' },
            take: MAX_DRAFT_RFQ_LINES + 1,
            select: {
              lineNo: true,
              requestedText: true,
              quantity: true,
              uomCode: true,
              requestedDueDate: true,
            },
          },
        },
      });
      if (!rfq) return null;

      let lineTextTruncated = false;
      const rfqNo = clipDraftContext(rfq.rfqNo, MAX_DRAFT_RFQ_FIELD_CHARS);
      const status = clipDraftContext(rfq.status, MAX_DRAFT_RFQ_FIELD_CHARS);
      const company = rfq.requesterCompanyName
        ? clipDraftContext(rfq.requesterCompanyName, MAX_DRAFT_RFQ_FIELD_CHARS)
        : null;
      const contact = rfq.requesterContactName
        ? clipDraftContext(rfq.requesterContactName, MAX_DRAFT_RFQ_FIELD_CHARS)
        : null;
      const text = JSON.stringify(
        {
          rfqNo: rfqNo.text,
          status: status.text,
          requesterCompany: company?.text ?? null,
          requesterContact: contact?.text ?? null,
          targetResponseAt: rfq.targetResponseAt?.toISOString() ?? null,
          additionalLinesOmitted: rfq.lines.length > MAX_DRAFT_RFQ_LINES,
          requestedLines: rfq.lines
            .slice(0, MAX_DRAFT_RFQ_LINES)
            .map((line) => {
              const requestedText = clipDraftContext(
                line.requestedText,
                MAX_DRAFT_RFQ_LINE_TEXT_CHARS,
              );
              const unit = clipDraftContext(
                line.uomCode,
                MAX_DRAFT_RFQ_FIELD_CHARS,
              );
              lineTextTruncated ||= requestedText.truncated || unit.truncated;
              return {
                lineNo: line.lineNo,
                requestedText: requestedText.text,
                quantity: line.quantity?.toString() ?? null,
                unit: unit.text,
                requestedDueDate: line.requestedDueDate?.toISOString() ?? null,
              };
            }),
        },
        null,
        2,
      );
      return {
        text,
        truncated:
          rfq.lines.length > MAX_DRAFT_RFQ_LINES ||
          lineTextTruncated ||
          rfqNo.truncated ||
          status.truncated ||
          Boolean(company?.truncated) ||
          Boolean(contact?.truncated),
      };
    } catch {
      this.logger.warn(
        `Linked RFQ context lookup failed for thread ${threadId}`,
      );
      throw new ServiceUnavailableException({
        code: 'AI_DRAFT_CONTEXT_UNAVAILABLE',
        message: 'Linked RFQ context is temporarily unavailable',
      });
    }
  }
}

