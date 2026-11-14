import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentsList } from './documents-list';
import type { PortalDocument } from '@/lib/domain';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
it('offers checked downloads for each native source, while unmapped rows remain unavailable', () => {
  const sources = ['generated_document', 'fiscal_document', 'linked_document'] as const;
  const items: PortalDocument[] = sources.map(source => ({ id: source, source, title: source, documentType: 'invoice', documentNo: source, status: 'issued', hasArtifact: true, sourceUpdatedAt: '2026-10-23', downloadState: 'check_on_download' }));
  items.push({ ...items[1]!, id: 'unmapped', hasArtifact: false, downloadState: 'provider_artifact_unavailable' });
  const html = renderToStaticMarkup(<DocumentsList items={items} />);
  expect(html.match(/>Download PDF<\/button>/g)).toHaveLength(3);
  expect(html.match(/Availability is checked when downloading\./g)).toHaveLength(3);
  expect(html).toContain('Download unavailable');
});
