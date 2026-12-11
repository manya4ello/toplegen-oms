import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import {
  cloneDefaultReferenceBootstrap,
  DEFAULT_REFERENCE_BOOTSTRAP,
} from './references.seed';
import type {
  ReferenceBootstrap,
  ReferenceCurrency,
  ReferenceWorkspace,
  UpsertReferenceCategoryRequest,
  UpsertReferenceCurrencyRequest,
  UpsertReferenceValueRequest,
} from './references.types';

@Injectable()
export class ReferencesService implements OnModuleInit {
  private bootstrap = cloneDefaultReferenceBootstrap();
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    this.bootstrap = await this.loadFromPrisma();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.bootstrap = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async listCurrencies(): Promise<ReferenceCurrency[]> {
    if (!this.prismaService.connectionEnabled) {
      return this.bootstrap.currencies
        .map(({ code, name, symbol }) => ({ code, name, symbol }))
        .sort((a, b) => a.code.localeCompare(b.code));
    }
    // RefCurrency is shared across tenants and keyed by code.
    return this.prismaService.refCurrency.findMany({
      select: { code: true, name: true, symbol: true },
      orderBy: { code: 'asc' },
    });
  }

  async getBootstrap(): Promise<ReferenceBootstrap> {
    await this.ensureCache();
    return this.bootstrap;
  }

  async getWorkspace(): Promise<ReferenceWorkspace> {
    await this.ensureCache();
    return {
      bootstrap: await this.getBootstrap(),
      summary: {
        currencies: this.bootstrap.currencies.length,
        unitsOfMeasure: this.bootstrap.unitsOfMeasure.length,
        brands: this.bootstrap.brands.length,
        manufacturers: this.bootstrap.manufacturers.length,
        categories: this.bootstrap.categories.length,
      },
    };
  }

  async upsertCurrency(
    input: UpsertReferenceCurrencyRequest,
    actor: AuthUser,
  ): Promise<ReferenceWorkspace> {
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    const symbol = input.symbol.trim();

    if (!code || !name || !symbol) {
      throw new BadRequestException('Code, name, and symbol are required');
    }

    const existing = this.bootstrap.currencies.find(
      (entry) => entry.code === code,
    );

    if (existing) {
      existing.name = name;
      existing.symbol = symbol;
    } else {
      this.bootstrap.currencies.push({ code, name, symbol });
      this.bootstrap.currencies.sort((left, right) =>
        left.code.localeCompare(right.code),
      );
    }

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.refCurrency.upsert({
        where: { code },
        update: { name, symbol },
        create: { code, name, symbol },
      });
    }

    await this.recordReferenceAudit(
      actor,
      'reference.currency_upserted',
      code,
      {
        code,
        name,
        symbol,
        mode: existing ? 'update' : 'create',
      },
    );

    return this.getWorkspace();
  }

  async upsertUnitOfMeasure(
    input: UpsertReferenceValueRequest,
    actor: AuthUser,
  ): Promise<ReferenceWorkspace> {
    const value = input.value.trim().toLowerCase();
    const previousValue = input.previousValue?.trim().toLowerCase() || null;

    if (!value) {
      throw new BadRequestException('Value is required');
    }

    const previousExists = previousValue
      ? this.bootstrap.unitsOfMeasure.includes(previousValue)
      : false;
    const exists = this.bootstrap.unitsOfMeasure.includes(value);

    if (previousExists && previousValue !== value) {
      this.bootstrap.unitsOfMeasure = this.bootstrap.unitsOfMeasure.filter(
        (item) => item !== previousValue,
      );
    }

    if (!exists || previousExists) {
      this.bootstrap.unitsOfMeasure = Array.from(
        new Set([...this.bootstrap.unitsOfMeasure, value]),
      ).sort();
    }

    if (this.prismaService.connectionEnabled) {
      if (previousExists && previousValue && previousValue !== value) {
        await this.prismaService.refUnitOfMeasure.update({
          where: { code: previousValue },
          data: { code: value },
        });
      } else {
        await this.prismaService.refUnitOfMeasure.upsert({
          where: { code: value },
          update: {},
          create: { code: value },
        });
      }
    }

    await this.recordReferenceAudit(
      actor,
      'reference.unit_of_measure_upserted',
      value,
      {
        value,
        previousValue,
        mode: previousExists ? 'update' : exists ? 'noop' : 'create',
      },
    );

    return this.getWorkspace();
  }

  async upsertBrand(
    input: UpsertReferenceValueRequest,
    actor: AuthUser,
  ): Promise<ReferenceWorkspace> {
    const value = input.value.trim();
    const previousValue = input.previousValue?.trim() || null;

    if (!value) {
      throw new BadRequestException('Value is required');
    }

    const previousExists = previousValue
      ? this.bootstrap.brands.includes(previousValue)
      : false;
    const exists = this.bootstrap.brands.includes(value);

    if (previousExists && previousValue !== value) {
      this.bootstrap.brands = this.bootstrap.brands.filter(
        (item) => item !== previousValue,
      );
    }

    if (!exists || previousExists) {
      this.bootstrap.brands = Array.from(
        new Set([...this.bootstrap.brands, value]),
      ).sort();
    }

    if (this.prismaService.connectionEnabled) {
      if (previousExists && previousValue && previousValue !== value) {
        await this.prismaService.refBrand.update({
          where: { name: previousValue },
          data: { name: value },
        });
      } else {
        await this.prismaService.refBrand.upsert({
          where: { name: value },
          update: {},
          create: { name: value },
        });
      }
    }

    await this.recordReferenceAudit(actor, 'reference.brand_upserted', value, {
      value,
      previousValue,
      mode: previousExists ? 'update' : exists ? 'noop' : 'create',
    });

    return this.getWorkspace();
  }

  async upsertManufacturer(
    input: UpsertReferenceValueRequest,
    actor: AuthUser,
  ): Promise<ReferenceWorkspace> {
    const value = input.value.trim();
    const previousValue = input.previousValue?.trim() || null;

    if (!value) {
      throw new BadRequestException('Value is required');
    }

    const previousExists = previousValue
      ? this.bootstrap.manufacturers.includes(previousValue)
      : false;
    const exists = this.bootstrap.manufacturers.includes(value);

    if (previousExists && previousValue !== value) {
      this.bootstrap.manufacturers = this.bootstrap.manufacturers.filter(
        (item) => item !== previousValue,
      );
    }

    if (!exists || previousExists) {
      this.bootstrap.manufacturers = Array.from(
        new Set([...this.bootstrap.manufacturers, value]),
      ).sort();
    }

    if (this.prismaService.connectionEnabled) {
      if (previousExists && previousValue && previousValue !== value) {
        await this.prismaService.refManufacturer.update({
          where: { name: previousValue },
          data: { name: value },
        });
      } else {
        await this.prismaService.refManufacturer.upsert({
          where: { name: value },
          update: {},
          create: { name: value },
        });
      }
    }

    await this.recordReferenceAudit(
      actor,
      'reference.manufacturer_upserted',
      value,
      {
        value,
        previousValue,
        mode: previousExists ? 'update' : exists ? 'noop' : 'create',
      },
    );

    return this.getWorkspace();
  }

  async upsertCategory(
    input: UpsertReferenceCategoryRequest,
    actor: AuthUser,
  ): Promise<ReferenceWorkspace> {
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    const parentId = input.parentId?.trim() || null;

    if (!code || !name) {
      throw new BadRequestException('Code and name are required');
    }

    if (
      parentId &&
      !this.bootstrap.categories.some((entry) => entry.id === parentId)
    ) {
      throw new BadRequestException('Parent category not found');
    }

    const existingById = input.id
      ? this.bootstrap.categories.find((entry) => entry.id === input.id)
      : null;
    const existingByCode = this.bootstrap.categories.find(
      (entry) => entry.code === code,
    );
    const existing = existingById ?? existingByCode ?? null;
    const id = existing?.id ?? input.id?.trim() ?? randomUUID();

    if (existing) {
      existing.code = code;
      existing.name = name;
      existing.parentId = parentId;
    } else {
      this.bootstrap.categories.push({ id, code, name, parentId });
    }

    this.bootstrap.categories.sort((left, right) =>
      left.code.localeCompare(right.code),
    );

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.refCategory.upsert({
        where: { id },
        update: { code, name, parentId },
        create: { id, code, name, parentId },
      });
    }

    await this.recordReferenceAudit(actor, 'reference.category_upserted', id, {
      id,
      code,
      name,
      parentId,
      mode: existing ? 'update' : 'create',
    });

    return this.getWorkspace();
  }

  private async seedIfNeeded(): Promise<void> {
    if (process.env.DATABASE_BASELINE_SEED === 'false') {
      return;
    }

    if ((await this.prismaService.refCurrency.count()) === 0) {
      await this.prismaService.refCurrency.createMany({
        data: DEFAULT_REFERENCE_BOOTSTRAP.currencies,
      });
    }

    if ((await this.prismaService.refUnitOfMeasure.count()) === 0) {
      await this.prismaService.refUnitOfMeasure.createMany({
        data: DEFAULT_REFERENCE_BOOTSTRAP.unitsOfMeasure.map((code) => ({
          code,
        })),
      });
    }

    if ((await this.prismaService.refBrand.count()) === 0) {
      await this.prismaService.refBrand.createMany({
        data: DEFAULT_REFERENCE_BOOTSTRAP.brands.map((name) => ({ name })),
      });
    }

    if ((await this.prismaService.refManufacturer.count()) === 0) {
      await this.prismaService.refManufacturer.createMany({
        data: DEFAULT_REFERENCE_BOOTSTRAP.manufacturers.map((name) => ({
          name,
        })),
      });
    }

    if ((await this.prismaService.refCategory.count()) === 0) {
      await this.prismaService.refCategory.createMany({
        data: DEFAULT_REFERENCE_BOOTSTRAP.categories,
      });
    }
  }

  private async loadFromPrisma(): Promise<ReferenceBootstrap> {
    const [currencies, unitsOfMeasure, brands, manufacturers, categories] =
      await Promise.all([
        this.listCurrencies(),
        this.prismaService.refUnitOfMeasure.findMany({
          orderBy: { code: 'asc' },
        }),
        this.prismaService.refBrand.findMany({ orderBy: { name: 'asc' } }),
        this.prismaService.refManufacturer.findMany({
          orderBy: { name: 'asc' },
        }),
        this.prismaService.refCategory.findMany({ orderBy: { code: 'asc' } }),
      ]);

    return {
      currencies,
      unitsOfMeasure: unitsOfMeasure.map((item) => item.code),
      brands: brands.map((item) => item.name),
      manufacturers: manufacturers.map((item) => item.name),
      categories: categories.map((item) => ({
        id: item.id,
        code: item.code,
        name: item.name,
        parentId: item.parentId,
      })),
    };
  }

  private async recordReferenceAudit(
    actor: AuthUser,
    action: string,
    entityLabel: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action,
      entityType: 'reference_data',
      entityLabel,
      detail,
    });
  }
}
