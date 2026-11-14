import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import type {
  CreateSavedViewRequest,
  SavedViewRecord,
  UpdateSavedViewRequest,
} from './saved-views.types';
import { VALID_ENTITY_TYPES } from './saved-views.types';

const VALID_SCOPES = new Set(['private', 'team', 'everyone']);
const NAME_MAX = 60;

@Injectable()
export class SavedViewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async list(entityType: string, actor: AuthUser): Promise<SavedViewRecord[]> {
    this.assertEntityType(entityType);
    const tenantId = this.tenantContext.getTenantId();

    // Show: my private + tenant's team + global everyone
    const rows = await this.prisma.userSavedView.findMany({
      where: {
        entityType,
        OR: [
          { userId: actor.id }, // mine, any scope
          { tenantId, scope: 'team' }, // team-scoped in this tenant
          { scope: 'everyone' }, // global system views
        ],
      },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => this.toDto(r, actor.id));
  }

  async create(
    input: CreateSavedViewRequest,
    actor: AuthUser,
  ): Promise<SavedViewRecord> {
    this.assertEntityType(input.entityType);
    const name = (input.name ?? '').trim();
    if (!name) throw new BadRequestException('Name is required');
    if (name.length > NAME_MAX) {
      throw new BadRequestException(`Name must be ${NAME_MAX} chars or fewer`);
    }
    const scope = input.scope ?? 'private';
    if (!VALID_SCOPES.has(scope))
      throw new BadRequestException(`Invalid scope: ${scope}`);
    if (scope === 'everyone' && !this.canManageEveryone(actor)) {
      throw new BadRequestException(
        'Only system admins can create everyone-scoped views',
      );
    }

    // If isDefault, clear other defaults for this user/entity
    const tenantId = this.tenantContext.getTenantId();
    if (input.isDefault) {
      await this.prisma.userSavedView.updateMany({
        where: {
          userId: actor.id,
          entityType: input.entityType,
          isDefault: true,
        },
        data: { isDefault: false },
      });
    }

    // Compute next position
    const last = await this.prisma.userSavedView.findFirst({
      where: { tenantId, entityType: input.entityType },
      orderBy: { position: 'desc' },
      select: { position: true },
    });

    const created = await this.prisma.userSavedView.create({
      data: {
        tenantId,
        userId: actor.id,
        entityType: input.entityType,
        name,
        scope,
        filters: this.cleanFilters(input.filters),
        sort: input.sort ?? null,
        position: (last?.position ?? -1) + 1,
        isDefault: !!input.isDefault,
      },
    });
    return this.toDto(created, actor.id);
  }

  async update(
    id: string,
    input: UpdateSavedViewRequest,
    actor: AuthUser,
  ): Promise<SavedViewRecord> {
    const existing = await this.prisma.userSavedView.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('View not found');

    // Ownership: only creator can edit (or system_admin for everyone-scoped).
    const isMine = existing.userId === actor.id;
    const canEditEveryone =
      existing.scope === 'everyone' && this.canManageEveryone(actor);
    if (!isMine && !canEditEveryone) {
      throw new BadRequestException('You can only edit your own saved views');
    }

    if (input.scope && !VALID_SCOPES.has(input.scope)) {
      throw new BadRequestException(`Invalid scope: ${input.scope}`);
    }
    if (input.scope === 'everyone' && !this.canManageEveryone(actor)) {
      throw new BadRequestException(
        'Only system admins can promote a view to everyone scope',
      );
    }
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new BadRequestException('Name cannot be empty');
      if (name.length > NAME_MAX)
        throw new BadRequestException(
          `Name must be ${NAME_MAX} chars or fewer`,
        );
    }

    if (input.isDefault === true) {
      await this.prisma.userSavedView.updateMany({
        where: {
          userId: existing.userId,
          entityType: existing.entityType,
          isDefault: true,
          NOT: { id },
        },
        data: { isDefault: false },
      });
    }

    const updated = await this.prisma.userSavedView.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.filters !== undefined
          ? { filters: this.cleanFilters(input.filters) }
          : {}),
        ...(input.sort !== undefined ? { sort: input.sort } : {}),
        ...(input.isDefault !== undefined
          ? { isDefault: input.isDefault }
          : {}),
        ...(input.position !== undefined ? { position: input.position } : {}),
      },
    });
    return this.toDto(updated, actor.id);
  }

  async delete(id: string, actor: AuthUser): Promise<{ id: string }> {
    const existing = await this.prisma.userSavedView.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('View not found');
    const isMine = existing.userId === actor.id;
    const canDeleteEveryone =
      existing.scope === 'everyone' && this.canManageEveryone(actor);
    if (!isMine && !canDeleteEveryone) {
      throw new BadRequestException('You can only delete your own saved views');
    }
    await this.prisma.userSavedView.delete({ where: { id } });
    return { id };
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private assertEntityType(entityType: string) {
    if (
      !VALID_ENTITY_TYPES.includes(
        entityType as (typeof VALID_ENTITY_TYPES)[number],
      )
    ) {
      throw new BadRequestException(`Invalid entityType: ${entityType}`);
    }
  }

  private canManageEveryone(actor: AuthUser): boolean {
    return actor.roles?.includes('system_admin') ?? false;
  }

  private cleanFilters(input?: Record<string, string>): Record<string, string> {
    if (!input || typeof input !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(input)) {
      if (typeof k !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)) continue;
      if (v === null || v === undefined) continue;
      const s = String(v).slice(0, 200);
      if (s) out[k] = s;
    }
    return out;
  }

  private toDto(
    row: {
      id: string;
      entityType: string;
      name: string;
      scope: string;
      filters: unknown;
      sort: string | null;
      position: number;
      isDefault: boolean;
      userId: string;
      createdAt: Date;
      updatedAt: Date;
    },
    actorId: string,
  ): SavedViewRecord {
    const scope = VALID_SCOPES.has(row.scope)
      ? (row.scope as SavedViewRecord['scope'])
      : 'private';
    const filters = this.cleanFilters(
      row.filters && typeof row.filters === 'object'
        ? (row.filters as Record<string, string>)
        : {},
    );
    return {
      id: row.id,
      entityType: row.entityType,
      name: row.name,
      scope,
      filters,
      sort: row.sort,
      position: row.position,
      isDefault: row.isDefault,
      isMine: row.userId === actorId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
