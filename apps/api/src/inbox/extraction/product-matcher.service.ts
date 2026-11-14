import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantContextService } from '../../common/tenant-context.service';
import { PrismaService } from '../../database/prisma.service';
import type { EmailExtractionPolicySnapshot } from '../../settings/email-extraction-settings.service';
import type { EvidencedExtractedItem } from './inbox-extraction-evidence';
import type {
  MatchedInboxItem,
  ProductMatchCandidate,
  ProductMatching,
} from './inbox-candidates.types';

const SCAN = 100;
const TOTAL_ROWS = 1_000;
const RETURNED = 5;
const BUDGET_MS = 3_000;
const GENERIC = new Set([
  'product',
  'products',
  'item',
  'items',
  'tool',
  'tools',
  'please',
  'quote',
  'quotation',
  'pcs',
  'units',
  'товар',
  'товары',
  'штук',
  'штуки',
  'מוצר',
  'מוצרים',
]);
type CatalogRow = {
  id: string;
  internalCode: string | null;
  defaultName: string;
  manufacturerPartNumber: string | null;
  brandName: string | null;
  manufacturerName: string | null;
  description?: string | null;
  identifiers?: Array<{ identifierValue: string }>;
};

function identifier(value: string | null | undefined): string | null {
  return value?.trim().replace(/\s+/g, ' ').toUpperCase() || null;
}
function text(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}
function literal(value: string | null): string {
  return (value ?? '').normalize('NFC').toLowerCase().normalize('NFC');
}
function similarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const grams = (value: string) => {
    const chars = Array.from(`  ${value}  `);
    return new Set(
      chars.slice(0, -2).map((_, i) => chars.slice(i, i + 3).join('')),
    );
  };
  const a = grams(left),
    b = grams(right);
  return (2 * [...a].filter((gram) => b.has(gram)).length) / (a.size + b.size);
}
function candidate(
  row: CatalogRow,
  matchedBy: string[],
  confidence: number,
  retrievalSimilarity: number,
  brandSimilarity: number | null,
  exact: boolean,
): ProductMatchCandidate {
  return {
    id: row.id,
    internalCode: row.internalCode,
    defaultName: row.defaultName,
    manufacturerPartNumber: row.manufacturerPartNumber,
    brandName: row.brandName,
    manufacturerName: row.manufacturerName,
    description: row.description?.slice(0, 1_000) ?? null,
    score: exact
      ? matchedBy.some((by) => by !== 'product_identifier')
        ? 100
        : 90
      : Math.round(confidence * 100),
    matchedBy,
    matchKind: exact ? 'exact' : 'fuzzy',
    matchConfidence: confidence,
    retrievalSimilarity,
    brandSimilarity,
  };
}
function queryFailure(error: unknown): string {
  const value = error as {
    code?: string;
    meta?: { code?: string; message?: string };
    message?: string;
  };
  if (value?.message === 'retrieval budget expired') return 'retrieval_budget';
  return value?.code === 'P2028' ||
    value?.meta?.code === '57014' ||
    /statement timeout|transaction.*timed out/i.test(value?.message ?? '')
    ? 'query_timeout'
    : 'database_unavailable';
}

@Injectable()
export class ProductMatcherService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async matchItems(
    tenantId: string,
    items: EvidencedExtractedItem[],
    policy: EmailExtractionPolicySnapshot,
  ): Promise<MatchedInboxItem[]> {
    if (tenantId !== this.tenantContext.getTenantId())
      throw new ForbiddenException(
        'Matching tenant differs from active tenant',
      );
    const deadline = Date.now() + BUDGET_MS;
    let retrievedRows = 0;
    const metadata = (values: Partial<ProductMatching>): ProductMatching => ({
      schemaVersion: 1,
      outcome: 'unknown',
      method: null,
      coverage: 'none',
      reason: null,
      retrievedRows: 0,
      truncated: false,
      matchConfidence: null,
      policyRevision: policy.revision,
      policyHash: policy.policyHash,
      confidenceThreshold: policy.confidenceThreshold,
      patternsHash: policy.patternsHash,
      ...values,
    });
    const empty = (
      item: EvidencedExtractedItem,
      values: Partial<ProductMatching>,
    ): MatchedInboxItem => ({
      ...item,
      matchStatus: 'not_found',
      matchedProductId: null,
      matchCandidates: [],
      matchCandidatesTruncated: Boolean(values.truncated),
      matching: metadata(values),
    });
    const suppressed = (item: EvidencedExtractedItem) =>
      policy.falseSkuPatterns.some((pattern) =>
        [item.sku, item.mpn].some(
          (value) => value !== null && literal(value).includes(pattern),
        ),
      );
    const active = items.slice(0, 40).filter((item) => !suppressed(item));
    const codes = [
      ...new Set(
        active
          .flatMap((item) => [identifier(item.sku), identifier(item.mpn)])
          .filter((value): value is string => value !== null),
      ),
    ];
    let exactRows: CatalogRow[] = [];
    let exactFailure: string | null = this.prisma.connectionEnabled
      ? null
      : 'database_unavailable';
    if (codes.length && !exactFailure) {
      try {
        exactRows = await this.read(deadline, (tx) =>
          tx.catalogProduct.findMany({
            where: {
              tenantId,
              isActive: true,
              OR: [
                { internalCode: { in: codes, mode: 'insensitive' } },
                { manufacturerPartNumber: { in: codes, mode: 'insensitive' } },
                {
                  identifiers: {
                    some: {
                      identifierValue: { in: codes, mode: 'insensitive' },
                    },
                  },
                },
              ],
            },
            select: {
              id: true,
              internalCode: true,
              defaultName: true,
              manufacturerPartNumber: true,
              brandName: true,
              manufacturerName: true,
              identifiers: {
                where: { identifierValue: { in: codes, mode: 'insensitive' } },
                select: { identifierValue: true },
              },
            },
            orderBy: { id: 'asc' },
            take: SCAN,
          }),
        );
        retrievedRows += exactRows.length;
        if (Date.now() >= deadline) exactFailure = 'retrieval_budget';
      } catch (error) {
        exactFailure = queryFailure(error);
      }
    }
    const exactTruncated = exactRows.length === SCAN;
    const groups = new Map<
      string,
      { candidates: ProductMatchCandidate[]; matching: ProductMatching }
    >();
    const results: MatchedInboxItem[] = [];
    for (const [index, item] of items.entries()) {
      if (index >= 40) {
        results.push(empty(item, { reason: 'mention_limit', truncated: true }));
        continue;
      }
      if (suppressed(item)) {
        results.push(
          empty(item, { outcome: 'suppressed', reason: 'false_sku_literal' }),
        );
        continue;
      }
      const itemCodes = new Set(
        [identifier(item.sku), identifier(item.mpn)].filter(Boolean),
      );
      if (exactFailure) {
        results.push(
          empty(item, {
            reason: exactFailure,
            coverage: 'incomplete',
            truncated: true,
          }),
        );
        continue;
      }
      const exact = exactRows
        .flatMap((row) => {
          const by: string[] = [];
          if (itemCodes.has(identifier(row.internalCode)))
            by.push('internal_code');
          if (itemCodes.has(identifier(row.manufacturerPartNumber)))
            by.push('manufacturer_part_number');
          if (
            row.identifiers?.some((value) =>
              itemCodes.has(identifier(value.identifierValue)),
            )
          )
            by.push('product_identifier');
          return by.length ? [candidate(row, by, 1, 1, null, true)] : [];
        })
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      if (exact.length || (itemCodes.size && exactTruncated)) {
        const truncated = exactTruncated || exact.length > RETURNED;
        const matched = exact.length === 1 && !exactTruncated;
        results.push({
          ...item,
          matchStatus: matched ? 'matched' : 'ambiguous',
          matchedProductId: matched ? exact[0]!.id : null,
          matchCandidates: exact.slice(0, RETURNED),
          matchCandidatesTruncated: truncated,
          matching: metadata({
            outcome: exactTruncated ? 'unknown' : 'evaluated',
            method: 'exact',
            coverage: exactTruncated ? 'incomplete' : 'complete_exact',
            reason: exactTruncated ? 'exact_scan_limit' : null,
            retrievedRows: exactRows.length,
            truncated,
            matchConfidence: exact[0]?.matchConfidence ?? null,
          }),
        });
        continue;
      }
      const description = text(item.description),
        brand = text(item.brand);
      const tokens = [...new Set(description.match(/[\p{L}\p{N}]+/gu) ?? [])]
        .filter(
          (token) =>
            Array.from(token).length >= 2 &&
            Array.from(token).length <= 48 &&
            !GENERIC.has(token),
        )
        .slice(0, 4);
      const brandAnchor =
        Array.from(brand).length >= 2 && !GENERIC.has(brand) ? brand : '';
      if (!tokens.length && !brandAnchor) {
        results.push(empty(item, { reason: 'no_usable_anchors' }));
        continue;
      }
      const key = JSON.stringify([description, brand]);
      let group = groups.get(key);
      if (!group) {
        let candidates: ProductMatchCandidate[] = [];
        let matching: ProductMatching;
        if (Date.now() >= deadline || retrievedRows >= TOTAL_ROWS) {
          matching = metadata({
            coverage: 'incomplete',
            reason:
              retrievedRows >= TOTAL_ROWS
                ? 'message_row_limit'
                : 'retrieval_budget',
            truncated: true,
          });
        } else {
          try {
            const take = Math.min(SCAN, TOTAL_ROWS - retrievedRows);
            const contains = (value: string) =>
              `%${value.replace(/[\\%_]/g, '\\$&')}%`;
            const anchors = tokens.map(
              (token) =>
                Prisma.sql`("defaultName" ILIKE ${contains(token)} OR "description" ILIKE ${contains(token)})`,
            );
            if (brandAnchor)
              anchors.push(
                Prisma.sql`("brandName" ILIKE ${contains(brandAnchor)} OR "manufacturerName" ILIKE ${contains(brandAnchor)})`,
              );
            // Bound description bytes at the DB projection, without reading pricing or the cache.
            const rows = await this.read(deadline, (tx) =>
              tx.$queryRaw<CatalogRow[]>(Prisma.sql`
              SELECT id, "internalCode", "defaultName", "manufacturerPartNumber", "brandName", "manufacturerName", left("description", 1000) AS description
              FROM catalog_products WHERE "tenantId" = ${tenantId} AND "isActive" = true
              AND (${Prisma.join(anchors, ' OR ')}) ORDER BY id ASC LIMIT ${take}`),
            );
            retrievedRows += rows.length;
            const expired = Date.now() >= deadline;
            const truncated = rows.length === take || expired;
            candidates = rows
              .map((row) => {
                const descriptionSimilarity = Math.max(
                  similarity(description, text(row.defaultName)),
                  similarity(description, text(row.description)),
                );
                const brandSimilarity = brand
                  ? Math.max(
                      similarity(brand, text(row.brandName)),
                      similarity(brand, text(row.manufacturerName)),
                    )
                  : null;
                const confidence = description
                  ? descriptionSimilarity *
                    (brandSimilarity === null
                      ? 1
                      : 0.75 + 0.25 * brandSimilarity)
                  : 0.5 * (brandSimilarity ?? 0);
                return candidate(
                  row,
                  ['description_brand_similarity'],
                  confidence,
                  descriptionSimilarity,
                  brandSimilarity,
                  false,
                );
              })
              .filter((value) => value.matchConfidence > 0)
              .sort(
                (a, b) =>
                  b.matchConfidence - a.matchConfidence ||
                  a.id.localeCompare(b.id),
              );
            matching = metadata({
              outcome: truncated ? 'unknown' : 'evaluated',
              method: 'fuzzy',
              coverage: 'bounded_token_search',
              reason: expired
                ? 'retrieval_budget'
                : truncated
                  ? retrievedRows >= TOTAL_ROWS
                    ? 'message_row_limit'
                    : 'fuzzy_scan_limit'
                  : 'token_limited_recall',
              retrievedRows: rows.length,
              truncated,
              matchConfidence: candidates[0]?.matchConfidence ?? null,
            });
          } catch (error) {
            matching = metadata({
              coverage: 'incomplete',
              reason: queryFailure(error),
              truncated: true,
            });
          }
        }
        group = { candidates, matching };
        groups.set(key, group);
      }
      const first = group.candidates[0],
        second = group.candidates[1];
      const matched =
        group.matching.outcome === 'evaluated' &&
        Boolean(
          first &&
          first.matchConfidence >= policy.confidenceThreshold &&
          first.matchConfidence - (second?.matchConfidence ?? 0) >=
            0.08 - Number.EPSILON,
        );
      results.push({
        ...item,
        matchStatus: matched
          ? 'matched'
          : group.candidates.length
            ? 'ambiguous'
            : 'not_found',
        matchedProductId: matched ? first!.id : null,
        matchCandidates: group.candidates.slice(0, RETURNED),
        matchCandidatesTruncated:
          group.matching.truncated || group.candidates.length > RETURNED,
        matching: { ...group.matching },
      });
    }
    return results;
  }

  private async read<T>(
    deadline: number,
    query: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('retrieval budget expired');
    return this.prisma.$transaction(
      async (tx) => {
        const acquiredRemaining = deadline - Date.now();
        if (acquiredRemaining <= 0) throw new Error('retrieval budget expired');
        await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(Math.min(1_000, acquiredRemaining))}, true)`;
        if (Date.now() >= deadline) throw new Error('retrieval budget expired');
        return query(tx);
      },
      {
        maxWait: Math.min(1_000, remaining),
        timeout: Math.min(1_100, remaining),
      },
    );
  }
}
