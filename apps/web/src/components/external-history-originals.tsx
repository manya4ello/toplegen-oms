'use client';

import { useEffect, useState } from 'react';
import { useLocale } from './providers';
import { intakeCopy } from '@/lib/external-intake-copy';
import { intakeRoutes, normalizePreview, objects, textValue, type IntakeKind, type IntakeReceipt } from '@/lib/external-intake';

/** Group originals can belong to another leg. Resolve only through the
 * kind-authorized ledger lookup; never guess an attachment or storage URL. */
export function ExternalHistoryOriginals({ kind, previewId, descriptors }: { kind: IntakeKind; previewId: string; descriptors: unknown }) {
  const { locale } = useLocale(); const c = intakeCopy(locale);
  const [receipt, setReceipt] = useState<IntakeReceipt | null>(null);
  const [state, setState] = useState('loading'); const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/proxy/${intakeRoutes[kind].base}/preview/${encodeURIComponent(previewId)}`, { credentials: 'include', cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error(response.status === 403 || response.status === 404 ? 'denied' : 'error');
      const result = normalizePreview(kind, await response.json());
      if (controller.signal.aborted) return;
      setReceipt(result.status === 'applied' ? result.receipt : null); setState(result.status === 'applied' ? '' : 'pending');
    }).catch(error => { if (!controller.signal.aborted) setState(error instanceof Error && error.message === 'denied' ? 'denied' : 'error'); });
    return () => controller.abort();
  }, [kind, previewId, attempt]);
  return <section className="space-y-2"><h2 className="font-semibold">{c('originals')}</h2>{receipt ? <ul>{receipt.files.map(file => <li key={file.fileId} className="break-words"><a className="text-accent underline" href={`/api/proxy/attachments/${encodeURIComponent(file.attachmentId)}/download`} download={file.fileName}>{file.fileName}</a></li>)}</ul> : <><ul>{objects(descriptors).map((file, index) => <li className="break-words" key={index}>{textValue(file.fileName)}</li>)}</ul><p role="status" className="text-sm">{c(state)}</p>{state !== 'loading' && <button className="rounded-input border border-border-2 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent" onClick={() => { setState('loading'); setAttempt(value => value + 1); }}>{c('retry')}</button>}</>}</section>;
}
