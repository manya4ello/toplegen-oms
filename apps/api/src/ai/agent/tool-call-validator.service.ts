import { Injectable, Logger } from '@nestjs/common';
import type { PermissionCode, AuthUser } from '../../auth/auth.types';
import type { AgentRiskLevel, ToolCallCandidate } from './agent.types';

interface ToolMeta {
  permission: PermissionCode;
  riskLevel: AgentRiskLevel;
}

const TOOL_PERMISSION_MAP: Record<string, ToolMeta> = {
  lookupCompany:           { permission: 'companies.read',    riskLevel: 'read'  },
  searchWiki:              { permission: 'ai.use',             riskLevel: 'read'  },
  extractRfqDraft:         { permission: 'rfq.read',          riskLevel: 'draft' },
  getMyOpenTasks:          { permission: 'ai.use',            riskLevel: 'read'  },
  getOpenRfqs:             { permission: 'rfq.read',          riskLevel: 'read'  },
  getOpenAlerts:           { permission: 'dashboard.read',    riskLevel: 'read'  },
  getPendingApprovals:     { permission: 'quotation.read',    riskLevel: 'read'  },
  getReceivables:          { permission: 'balances.read',     riskLevel: 'read'  },
  getRfqLines:             { permission: 'rfq.read',          riskLevel: 'read'  },
  findProductsInCatalog:   { permission: 'products.read',     riskLevel: 'read'  },
  applyPricingRules:       { permission: 'pricing.manage',    riskLevel: 'read'  },
  buildQuotationDraft:     { permission: 'quotation.manage',  riskLevel: 'draft' },
  classifyClaimType:       { permission: 'claim.read',        riskLevel: 'read'  },
  extractClaimFields:      { permission: 'claim.read',        riskLevel: 'read'  },
  lookupLinkedOrder:       { permission: 'sales_order.read',  riskLevel: 'read'  },
  buildClaimDraft:         { permission: 'claim.write',       riskLevel: 'draft' },
  getShipmentDetail:       { permission: 'shipment.read',     riskLevel: 'read'  },
  summarizeShipmentState:  { permission: 'shipment.read',     riskLevel: 'read'  },
};

export interface ToolValidationResult {
  allowed: boolean;
  riskLevel: AgentRiskLevel;
  blockedReason?: string;
  candidate: ToolCallCandidate;
}

export interface ToolValidationPolicy {
  /** The current skill's explicit tool envelope. Empty means no tool is allowed. */
  allowedTools?: ReadonlySet<string>;
}

@Injectable()
export class ToolCallValidatorService {
  private readonly logger = new Logger(ToolCallValidatorService.name);

  validate(
    toolName: string,
    args: Record<string, unknown>,
    user: AuthUser,
    policy: ToolValidationPolicy = {},
  ): ToolValidationResult {
    const meta = TOOL_PERMISSION_MAP[toolName];

    if (!meta) {
      this.logger.warn(`Unknown tool "${toolName}" requested — blocked`);
      return {
        allowed: false,
        riskLevel: 'read',
        blockedReason: `Unknown tool: ${toolName}`,
        candidate: { toolName, args, riskLevel: 'read', requiredPermission: 'ai.use' },
      };
    }

    const candidate: ToolCallCandidate = {
      toolName,
      args,
      riskLevel: meta.riskLevel,
      requiredPermission: meta.permission,
    };

    if (policy.allowedTools && !policy.allowedTools.has(toolName)) {
      this.logger.warn(`Tool "${toolName}" is outside the active skill envelope — blocked`);
      return {
        allowed: false,
        riskLevel: meta.riskLevel,
        blockedReason: `Tool is not allowed for the active skill: ${toolName}`,
        candidate,
      };
    }

    if (!user.permissions.includes(meta.permission)) {
      this.logger.warn(
        `User ${user.login} blocked from tool "${toolName}" — needs ${meta.permission}`,
      );
      return {
        allowed: false,
        riskLevel: meta.riskLevel,
        blockedReason: `Missing permission: ${meta.permission}`,
        candidate,
      };
    }

    return { allowed: true, riskLevel: meta.riskLevel, candidate };
  }

  getToolMeta(toolName: string): ToolMeta | undefined {
    return TOOL_PERMISSION_MAP[toolName];
  }
}
