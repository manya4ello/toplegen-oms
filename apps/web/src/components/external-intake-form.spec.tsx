/** @jest-environment jsdom */
import { createHash, randomUUID } from 'node:crypto';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { intakeRoutes, intakeStorageKey, readRecovery, type OriginalFile, type SourceObject } from '@/lib/external-intake';
import { requestIntake } from '@/lib/external-intake-request';
import { ExternalIntakeForm } from './external-intake-form';

jest.mock('./providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/lib/external-intake-request', () => ({ requestIntake: jest.fn(), RequestError: class extends Error {} }));

const request = jest.mocked(requestIntake);
const actor = { id: 'rep', tenantId: 'tenant', permissions: ['*'] };
const storageKey = intakeStorageKey(actor, 'customer_po');
const route = intakeRoutes.customer_po.base;
const firstReference = 'QT-2099-1001';
const secondReference = 'QT-2099-1002';
const files = [firstReference, secondReference].map(reference => {
  const content = new Uint8Array(Buffer.from(`%PDF synthetic PO with ${reference}`)).buffer;
  const file = new File([content], 'same-original-name.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => content });
  return {
    file,
    descriptor: {
      fileId: 'file-1', fileName: file.name, mimeType: file.type, fileSize: file.size,
      contentHash: createHash('sha256').update(new Uint8Array(content)).digest('hex'),
    } satisfies OriginalFile,
  };
});

function mockApi() {
  const previews = new Map<string, SourceObject>();
  const submissions: SourceObject[] = [];
  const reads: File[] = [];
  request.mockImplementation(async (path, init) => {
    if (path === 'auth/me') return { user: actor };
    if (path.startsWith('companies?')) return { items: [{ id: 'customer', displayName: 'Synthetic customer', isActive: true }] };
    if (path.startsWith('products?')) return { items: [] };
    if (path === `${route}/quotation-references`) {
      const [original] = (init?.body as FormData).getAll('files');
      const reference = original === files[0]!.file ? firstReference : secondReference;
      reads.push(original as File);
      return { status: 'read', references: [reference] };
    }
    if (path === `${route}/preview`) {
      const input = JSON.parse(init?.body as string) as SourceObject;
      const references = input.documentaryQuoteReferences as string[] | undefined;
      const previewId = `preview-${submissions.push(input)}`;
      const preview = {
        input, previewId, files: input.files, ledgerStatus: 'previewed', canonicalEntities: [],
        receipt: null, previewHash: previewId, unmatchedLines: [], expiresAt: '2099-12-01T00:00:00Z',
        reconciliation: { customer: { name: 'Synthetic customer' }, documentaryCandidates: (references ?? []).map(reference => ({
          eligible: true, rfqId: `rfq-${reference}`, rfqNo: `RFQ-${reference}`, quotationId: reference, quotationNo: reference,
        })) },
      };
      previews.set(previewId, preview);
      return preview;
    }
    if (path.startsWith(`${route}/preview/`)) return previews.get(path.split('/').at(-1)!);
    throw new Error(`Unexpected request ${path}`);
  });
  return { submissions, reads, previews };
}

function change(id: string, value: string) {
  fireEvent.change(screen.getByTestId(id), { target: { value } });
}

async function previewWith(file: File) {
  fireEvent.change(screen.getByTestId('originals'), { target: { files: [file] } });
  const button = screen.getByTestId('preview-button') as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.submit(button.closest('form')!);
  await screen.findByTestId('intake-review');
}

async function fillSourceFacts() {
  const party = await screen.findByTestId('party');
  await within(party).findByRole('option', { name: 'Synthetic customer' });
  change('party', 'customer');
  change('source-reference', 'SYNTH-PO');
  change('execution', 'not_executed');
  change('fact-sourceIssuedAt', '2099-10-08');
  change('fact-currencyCode', 'USD');
  change('fact-paymentTerms', 'Net 30');
  change('fact-incoterm', 'EXW');
  change('line-description', 'Synthetic valve');
  change('line-quantity', '1');
  change('line-uom', 'EA');
  change('line-unitPrice', '12');
}

beforeEach(() => {
  localStorage.clear();
  request.mockReset();
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
  Object.defineProperty(crypto, 'subtle', { configurable: true, value: {
    digest: async (_algorithm: string, content: ArrayBuffer) => createHash('sha256').update(new Uint8Array(content)).digest(),
  } });
});

it('recovers the reviewed originals and consent, then reads the replacement PDF and requires fresh consent', async () => {
  const { submissions, reads, previews } = mockApi();
  const current = render(<ExternalIntakeForm kind="customer_po" />);
  await fillSourceFacts();
  await previewWith(files[0]!.file);
  fireEvent.click(screen.getByTestId(`documentary-candidate-rfq-${firstReference}-${firstReference}`));
  await screen.findByText('Link confirmed for this import');
  const oldPointer = readRecovery(localStorage, storageKey);
  expect(oldPointer?.files).toEqual([files[0]!.descriptor]);
  current.unmount();

  render(<ExternalIntakeForm kind="customer_po" />);
  await screen.findByText('Link confirmed for this import');
  expect((screen.getByTestId('apply-button') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByTestId('reselect-originals'), { target: { files: [files[1]!.file] } });
  await screen.findByRole('alert');
  expect(readRecovery(localStorage, storageKey)).toEqual(oldPointer);
  expect((screen.getByTestId('apply-button') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByTestId('reselect-originals'), { target: { files: [files[0]!.file] } });
  await waitFor(() => expect((screen.getByTestId('apply-button') as HTMLButtonElement).disabled).toBe(false));

  fireEvent.click(screen.getByRole('button', { name: 'Edit facts' }));
  expect((screen.getByTestId('fact-documentaryQuoteReferences') as HTMLInputElement).value).toBe('');
  await previewWith(files[1]!.file);
  expect(reads).toEqual([files[0]!.file, files[1]!.file]);
  expect(submissions.at(-1)).toMatchObject({ documentaryQuoteReferences: [secondReference], files: [files[1]!.descriptor] });
  expect(submissions.at(-1)).not.toHaveProperty('documentaryLink');
  expect(screen.queryByText('Link confirmed for this import')).toBeNull();
  expect(screen.queryByRole('link', { name: firstReference })).toBeNull();
  expect(screen.getByRole('link', { name: secondReference })).toBeTruthy();
  expect(readRecovery(localStorage, storageKey)?.operationKey).not.toBe(oldPointer?.operationKey);
  expect(previews.get(oldPointer!.previewId)?.input).toMatchObject({
    documentaryQuoteReferences: [firstReference], files: [files[0]!.descriptor],
    documentaryLink: { rfqId: `rfq-${firstReference}`, quotationId: firstReference },
  });
});

it('preserves a manual transcription across recovery and same-original reselection', async () => {
  const { submissions, reads } = mockApi();
  const current = render(<ExternalIntakeForm kind="customer_po" />);
  await fillSourceFacts();
  change('fact-documentaryQuoteReferences', firstReference);
  await previewWith(files[0]!.file);
  expect(localStorage.getItem(storageKey)).not.toContain(firstReference);
  current.unmount();
  render(<ExternalIntakeForm kind="customer_po" />);
  await screen.findByTestId('intake-review');
  fireEvent.click(screen.getByRole('button', { name: 'Edit facts' }));
  expect((screen.getByTestId('fact-documentaryQuoteReferences') as HTMLInputElement).value).toBe(firstReference);
  await previewWith(files[0]!.file);
  expect(reads).toEqual([]);
  expect(submissions.at(-1)).toMatchObject({ documentaryQuoteReferences: [firstReference] });
  fireEvent.click(screen.getByRole('button', { name: 'Edit facts' }));
  await previewWith(files[1]!.file);
  expect(reads).toEqual([files[1]!.file]);
  expect(submissions.at(-1)).toMatchObject({ documentaryQuoteReferences: [secondReference] });
});
