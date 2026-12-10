import { noIdempotencyEffect } from '../common/idempotency-retention';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from '../companies/companies.service';
import {
  resolveExactContact,
  type ExactContactResolution,
} from '../companies/contact-resolution';
import { IdempotencyService } from '../common/idempotency.service';
import { normalizeRfqLineQuantity } from '../rfqs/rfq-line-defaults';
import { RfqsService } from '../rfqs/rfqs.service';
import type { ReviewedRfqIntakeLine } from '../rfqs/rfqs.types';
import { EntityResolverService } from './entity-resolver.service';
import type { EntityResolutionCandidate } from './api-entity-resolution.types';
import type {
  ApiActionRfqLineInput,
  ConfirmCreateRfqRequest,
  ConfirmCreateRfqResponse,
  PrepareCreateRfqRequest,
  PrepareCreateRfqResponse,
  PreparedRfqPlan,
} from './api-action.types';

@Injectable()
export class ApiActionService {
  constructor(
    private readonly entityResolver: EntityResolverService,
    private readonly companiesService: CompaniesService,
    private readonly rfqsService: RfqsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  async prepareCreateRfq(
    input: PrepareCreateRfqRequest,
    actor: AuthUser,
  ): Promise<PrepareCreateRfqResponse> {
    const lines = this.normalizeLines(input.lines);
    if (lines.length === 0) {
      return this.validationError('At least one RFQ line is required', [
        'ask_user_for_requested_product_or_service',
      ]);
    }

    const company = input.requesterCompanyId
      ? await this.resolveCompanyById(input.requesterCompanyId, actor)
      : await this.resolveCompanyByName(input.requesterCompanyName, actor);

    if (!company.resolved) {
      return {
        action: 'rfq.create',
        status: 'needs_clarification',
        code: company.code,
        message: company.message,
        confirmationRequired: false,
        resolved: null,
        candidates: company.candidates,
        suggestedActions: company.suggestedActions,
        plan: null,
        confirmEndpoint: '/api/v1/actions/rfqs/confirm',
      };
    }

    const contact = await this.resolveContactReference(
      company.resolved.id,
      input,
    );
    if (contact.status === 'not_found' || contact.status === 'ambiguous') {
      return this.contactClarification(company.resolved, contact);
    }
    const resolvedContact = contact.status === 'exact' ? contact.contact : null;

    const plan: PreparedRfqPlan = {
      action: 'rfq.create',
      requesterCompanyId: company.resolved.id,
      requesterCompanyName: company.resolved.label,
      requesterContactName: resolvedContact?.fullName,
      requesterContactEmail: resolvedContact?.email || undefined,
      requesterContactId: resolvedContact?.id,
      responsibleUserId: input.responsibleUserId?.trim() || actor.id,
      responsibleRoleCode:
        input.responsibleRoleCode?.trim() || actor.roles?.[0] || '',
      responsibleUser: input.responsibleUser?.trim() || undefined,
      nextAction:
        input.nextAction?.trim() ||
        'Review the AI-confirmed request and start sourcing',
      targetResponseAt: input.targetResponseAt,
      notes: input.notes?.trim() || undefined,
      lines,
      effects: [
        'Create one RFQ in status new',
        'Attach the resolved requester company to the RFQ',
        'Write RFQ creation to audit log',
      ],
    };

    return {
      action: 'rfq.create',
      status: 'needs_confirmation',
      code: 'NEEDS_CONFIRMATION',
      message: `Ready to create RFQ for ${company.resolved.label}. Confirm to execute.`,
      confirmationRequired: true,
      resolved: { company: company.resolved },
      candidates: [company.resolved],
      suggestedActions: ['confirm', 'cancel', 'edit_request'],
      plan,
      confirmEndpoint: '/api/v1/actions/rfqs/confirm',
    };
  }

  async confirmCreateRfq(
    input: ConfirmCreateRfqRequest,
    actor: AuthUser,
    idempotencyKey?: string,
    source: 'mcp' | 'offline' = 'offline',
  ): Promise<ConfirmCreateRfqResponse> {
    if (!input.confirmed) {
      throw new BadRequestException({
        code: 'CONFIRMATION_REQUIRED',
        message:
          'Set confirmed=true after the user approves the prepared RFQ action',
        confirmationRequired: true,
        suggestedActions: ['call_prepare_first', 'ask_user_to_confirm'],
      });
    }

    const submissionId = idempotencyKey?.trim();
    if (!submissionId) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required when confirming RFQ creation',
      });
    }

    const result = await this.idempotencyService.run<ConfirmCreateRfqResponse>(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: submissionId,
        method: 'POST',
        path: '/api/v1/actions/rfqs/confirm',
        requestBody: input,
      },
      async () => {
        const prepared = await this.prepareCreateRfq(input, actor);
        if (prepared.status !== 'needs_confirmation' || !prepared.plan) {
          throw noIdempotencyEffect(new ConflictException(prepared));
        }

        const workspace = await this.rfqsService.confirmReviewedIntake(
          {
            requesterCompanyId: prepared.plan.requesterCompanyId,
            requesterContactId: prepared.plan.requesterContactId,
            responsibleUserId: prepared.plan.responsibleUserId,
            responsibleRoleCode: prepared.plan.responsibleRoleCode,
            nextAction: prepared.plan.nextAction,
            targetResponseAt: prepared.plan.targetResponseAt,
            sourceNotes:
              prepared.plan.notes?.trim() ||
              'RFQ confirmed through the AI action API',
            lines: prepared.plan.lines,
          },
          actor,
          submissionId,
          {
            sourceType: source,
            sourceChannel:
              source === 'mcp' ? 'mcp:ai-confirm:rfq' : 'ai-confirm:rfq',
            label: source === 'mcp' ? 'MCP AI action' : 'AI action API',
          },
        );

        return {
          status: 'created',
          item: workspace.rfq,
          workspace,
        };
      },
    );

    if (result.replayed) {
      return {
        ...result.response,
        idempotentReplay: true,
      };
    }

    return result.response;
  }

  private async resolveCompanyByName(
    requesterCompanyName: string | undefined,
    actor: AuthUser,
  ): Promise<{
    code: 'COMPANY_NOT_FOUND' | 'AMBIGUOUS_MATCH';
    message: string;
    resolved: EntityResolutionCandidate | null;
    candidates: EntityResolutionCandidate[];
    suggestedActions: string[];
  }> {
    const name = requesterCompanyName?.trim();
    if (!name) {
      return {
        code: 'COMPANY_NOT_FOUND',
        message: 'Requester company is required',
        resolved: null,
        candidates: [],
        suggestedActions: [
          'ask_user_for_company_name',
          'retry_with_company_id',
        ],
      };
    }

    const resolution = await this.entityResolver.resolveCompany(
      { name },
      actor,
    );
    if (resolution.status === 'exact') {
      return {
        code: 'COMPANY_NOT_FOUND',
        message: resolution.message,
        resolved: resolution.resolved,
        candidates: resolution.candidates,
        suggestedActions: resolution.suggestedActions,
      };
    }

    return {
      code:
        resolution.code === 'AMBIGUOUS_MATCH'
          ? 'AMBIGUOUS_MATCH'
          : 'COMPANY_NOT_FOUND',
      message: resolution.message,
      resolved: null,
      candidates: resolution.candidates,
      suggestedActions: resolution.suggestedActions,
    };
  }

  private async resolveCompanyById(
    companyId: string,
    actor: AuthUser,
  ): Promise<{
    code: 'COMPANY_NOT_FOUND' | 'AMBIGUOUS_MATCH';
    message: string;
    resolved: EntityResolutionCandidate | null;
    candidates: EntityResolutionCandidate[];
    suggestedActions: string[];
  }> {
    try {
      const workspace =
        await this.companiesService.getCompanyWorkspace(companyId);
      const visible = await this.companiesService.listCompanies(
        workspace.company.displayName,
        undefined,
        actor,
      );
      if (!visible.some((company) => company.id === companyId)) {
        throw new Error('Company is outside actor visibility');
      }
      return {
        code: 'COMPANY_NOT_FOUND',
        message: 'company resolved',
        resolved: {
          id: workspace.company.id,
          type: 'company',
          label: workspace.company.displayName,
          secondaryLabel: [workspace.company.legalName, workspace.company.taxId]
            .filter(Boolean)
            .join(' · '),
          relevance: 100,
          reason: 'exact companyId match',
          href: `/app/companies/${workspace.company.id}`,
        },
        candidates: [],
        suggestedActions: ['use_resolved_entity'],
      };
    } catch {
      return {
        code: 'COMPANY_NOT_FOUND',
        message: 'Company not found',
        resolved: null,
        candidates: [],
        suggestedActions: ['retry_with_company_name', 'create_company'],
      };
    }
  }

  private validationError(
    message: string,
    suggestedActions: string[],
  ): PrepareCreateRfqResponse {
    return {
      action: 'rfq.create',
      status: 'needs_clarification',
      code: 'VALIDATION_ERROR',
      message,
      confirmationRequired: false,
      resolved: null,
      candidates: [],
      suggestedActions,
      plan: null,
      confirmEndpoint: '/api/v1/actions/rfqs/confirm',
    };
  }

  private async resolveContactReference(
    companyId: string,
    input: Pick<
      PrepareCreateRfqRequest,
      'requesterContactId' | 'requesterContactName' | 'requesterContactEmail'
    >,
  ): Promise<ExactContactResolution> {
    if (
      !input.requesterContactId?.trim() &&
      !input.requesterContactName?.trim() &&
      !input.requesterContactEmail?.trim()
    ) {
      return { status: 'omitted', contact: null, matches: [] };
    }
    try {
      const workspace =
        await this.companiesService.getCompanyWorkspace(companyId);
      return resolveExactContact(workspace.contacts, {
        id: input.requesterContactId,
        name: input.requesterContactName,
        email: input.requesterContactEmail,
      });
    } catch {
      return { status: 'not_found', contact: null, matches: [] };
    }
  }

  private contactClarification(
    company: EntityResolutionCandidate,
    resolution: Extract<
      ExactContactResolution,
      { status: 'not_found' | 'ambiguous' }
    >,
  ): PrepareCreateRfqResponse {
    const ambiguous = resolution.status === 'ambiguous';
    return {
      action: 'rfq.create',
      status: 'needs_clarification',
      code: ambiguous ? 'AMBIGUOUS_CONTACT' : 'CONTACT_NOT_FOUND',
      message: ambiguous
        ? 'More than one contact exactly matches the supplied fields'
        : 'No contact exactly matches the supplied id, name, and email',
      confirmationRequired: false,
      resolved: { company },
      candidates: resolution.matches.map((contact) => ({
        id: contact.id,
        type: 'contact' as const,
        label: contact.fullName,
        secondaryLabel: contact.email,
        relevance: 100,
        reason: 'exact supplied contact fields',
        href: `/app/companies/${company.id}`,
      })),
      suggestedActions: [
        'ask_user_to_choose_contact',
        'retry_with_contact_id',
        'omit_contact_if_unknown',
      ],
      plan: null,
      confirmEndpoint: '/api/v1/actions/rfqs/confirm',
    };
  }

  private normalizeLines(
    lines: ApiActionRfqLineInput[] | undefined,
  ): ReviewedRfqIntakeLine[] {
    return (lines ?? [])
      .map((line, index) => {
        const quantity = normalizeRfqLineQuantity(line.quantity);
        if (!quantity.ok) throw new BadRequestException(`lines[${index}]: ${quantity.reason}`);
        return {
          requestedText: line.requestedText?.trim() ?? '',
          productId: line.productId?.trim() || undefined,
          quantity: quantity.value,
          uom: line.uom?.trim() || 'pcs',
          targetPrice: line.targetPrice,
          requestedDueDate: line.requestedDueDate,
        };
      })
      .filter((line) => line.requestedText.length > 0)
      .slice(0, 100);
  }
}
