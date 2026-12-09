import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';

import type { MeetingPartyView } from './meeting-report.types';

export type MeetingParty = MeetingPartyView;
interface RecordMarkers {
  id?: string | null;
  number?: string | null;
  companyIds?: (string | null | undefined)[];
  labels?: (string | null | undefined)[];
}

const uatLabel = /(?:^|[^\p{L}\p{N}])UAT(?=$|[^\p{L}\p{N}])|^E2E[\s:_-]|\[(?:test|тест)\]/iu;
const reviewLabel = /(?:^|[^\p{L}\p{N}])(?:на проверку|на проверке|for review|needs review)(?=$|[^\p{L}\p{N}])|\[review\]/iu;
const countryNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
function country(code: string | null): string | null {
  const value = code?.trim().toUpperCase();
  if (!value) return null;
  if (['IL', 'ISR', 'ISRAEL', 'ИЗРАИЛЬ', 'ישראל'].includes(value)) return 'IL';
  return /^[A-Z]{2}$/.test(value) && value !== 'ZZ' && countryNames.of(value) ? value : null;
}
const text = (value: string) => value.trim().toLowerCase();
const unspecified: MeetingParty = { id: null, name: null, countryCode: null, territory: 'customer_unspecified', review: false, uat: false };

export interface MeetingClassification {
  tenantId: string;
  actorId: string;
  includeUat: boolean;
  visibleCompany(id: string): boolean;
  isUat(markers: RecordMarkers): boolean;
  companiesWithoutCountry: { id: string; name: string; href: string; review: boolean; uat: boolean }[];
  party(companyId?: string | null, name?: string | null, endCustomerId?: string | null, endCustomerName?: string | null): MeetingParty;
  excluded(markers: RecordMarkers): boolean;
  markers(markers: RecordMarkers): { review: boolean; uat: boolean };
}

@Injectable()
export class MeetingClassificationService {
  constructor(private readonly db: PrismaService, private readonly ctx: TenantContextService) {}

  async context(actor: AuthUser, includeUat = false): Promise<MeetingClassification> {
    const tenantId = this.ctx.getTenantId();
    if (actor.tenantId !== tenantId || !isHumanPrincipal(actor.principalType) || actor.portalCompanyId || actor.portalRole ||
      actor.roles.some(role => role.startsWith('customer_')) || !actor.permissions.includes('companies.read')) throw new ForbiddenException();
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Meeting report database unavailable');
    const [companies, tenant, settings] = await Promise.all([
      this.db.crmCompany.findMany({ where: { tenantId, ...companyVisibilityWhere(actor) },
        select: { id: true, displayName: true, legalName: true, taxId: true, countryCode: true, roles: { select: { roleType: true } } },
        orderBy: [{ displayName: 'asc' }, { id: 'asc' }] }),
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      this.db.systemSettings.findMany({ where: { tenantId, key: { in: ['company.name', 'company.taxId'] } }, select: { key: true, value: true } }),
    ]);
    const companySettings = new Map(settings.map(s => [s.key, s.value.trim()]));
    const orgNames = [tenant?.name, companySettings.get('company.name')].filter((name): name is string => !!name).map(text);
    const orgTaxId = companySettings.get('company.taxId');
    const ownLabel = (name: string) => /\s*\(internal\)$/i.test(name.trim()) &&
      orgNames.includes(text(name.replace(/\s*\(internal\)\s*$/i, '')));
    const byId = new Map<string, MeetingParty>();
    const own = new Set<string>();
    for (const company of companies) {
      const names = [company.displayName, company.legalName];
      const roles = company.roles.map(role => text(role.roleType));
      const countryCode = country(company.countryCode);
      byId.set(company.id, {
        id: company.id, name: company.displayName, countryCode,
        territory: !countryCode ? 'unknown_country' : countryCode === 'IL' ? 'israel' : 'abroad',
        review: roles.includes('review') || names.some(name => reviewLabel.test(name)),
        uat: roles.includes('uat') || roles.includes('test') || names.some(name => uatLabel.test(name)),
      });
      if (roles.includes('internal') || (orgTaxId && orgTaxId === company.taxId?.trim()) || names.some(ownLabel)) own.add(company.id);
    }
    const resolve = (id?: string | null, label?: string | null): MeetingParty => {
      // An inaccessible or foreign ID must never acquire a visible name, country or card link.
      if (id) return byId.get(id) ?? unspecified;
      const name = label?.trim();
      return name ? { ...unspecified, name, territory: 'unknown_country', review: reviewLabel.test(name), uat: uatLabel.test(name) } : unspecified;
    };
    const markers = ({ id, number, companyIds = [], labels = [] }: RecordMarkers) => {
      const names = [id, number, ...labels].filter((s): s is string => !!s);
      const linked = companyIds.flatMap(key => key && byId.has(key) ? [byId.get(key)!] : []);
      return { uat: names.some(name => uatLabel.test(name)) || linked.some(c => c.uat),
        review: names.some(name => reviewLabel.test(name)) || linked.some(c => c.review) };
    };
    return {
      tenantId, actorId: actor.id, includeUat,
      visibleCompany: id => byId.has(id),
      isUat: record => markers(record).uat,
      companiesWithoutCountry: companies.flatMap(c => {
        const party = byId.get(c.id)!;
        return party.countryCode || (party.uat && !includeUat) ? [] : [{ id: c.id, name: c.displayName, href: '/app/companies/' + c.id, review: party.review, uat: party.uat }];
      }),
      party(id, name, endId, endName) {
        const internal = (key?: string | null, label?: string | null) => key ? own.has(key) : !!label && ownLabel(label);
        if (!internal(id, name)) return resolve(id, name);
        return internal(endId, endName) ? unspecified : resolve(endId, endName);
      },
      markers,
      excluded: record => !includeUat && markers(record).uat,
    };
  }
}
