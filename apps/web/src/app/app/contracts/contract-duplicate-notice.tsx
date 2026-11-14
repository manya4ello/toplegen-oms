import Link from 'next/link';
import type { ContractNumberDuplicate } from './contract-form-model';
import type { ContractsCopy } from './contract-presentation';

/**
 * What the operator sees when the paper number they entered already belongs
 * to another contract of the same company (D2).
 *
 * It names the existing contract and links to it. There is deliberately no
 * "create anyway" control: the owner's decision is to show what was found
 * and refuse the second contract, so the only ways forward are opening the
 * existing contract or correcting the number in the form behind this panel.
 * Mirrors `sales-order-duplicate-notice.tsx` (BUG-205).
 */
export function ContractDuplicateNotice({
  copy,
  number,
  duplicate,
}: {
  copy: ContractsCopy['duplicate'];
  number: string;
  duplicate: ContractNumberDuplicate;
}) {
  // The description names two values inline inside an otherwise-RTL Hebrew
  // sentence: a plain string.replace() would leave them unisolated, and the
  // bidi algorithm can visually scramble a Latin/digit run sitting inside
  // running RTL text. Split on the two tokens instead so each substituted
  // value gets its own <bdi>, the way entity-attachments.tsx isolates a file
  // size or a date inside its own running-text line.
  const [beforeNumber, afterNumber] = copy.description.split('{number}');
  const [betweenTokens, afterContractNo] = (afterNumber ?? '').split('{contractNo}');
  const [openBefore, openAfter] = copy.open.split('{contractNo}');
  const before = beforeNumber ?? '';
  const between = betweenTokens ?? '';
  const after = afterContractNo ?? '';
  const linkBefore = openBefore ?? '';
  const linkAfter = openAfter ?? '';

  return (
    <div
      role="alert"
      className="rounded-input border border-tone-warning-bd bg-tone-warning-bg px-3 py-2.5 text-sm leading-5 text-tone-warning-fg"
    >
      <p className="font-medium">{copy.heading}</p>
      <p className="mt-1">
        {before}
        <bdi>{number}</bdi>
        {between}
        <bdi>{duplicate.existingContractNo}</bdi>
        {after}
      </p>
      <Link
        href={`/app/contracts/${duplicate.existingContractId}`}
        className="mt-2 inline-flex h-8 items-center justify-center rounded-input border border-tone-warning-bd bg-surface px-3 text-xs font-medium text-text-1 transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
      >
        {linkBefore}
        <bdi>{duplicate.existingContractNo}</bdi>
        {linkAfter}
      </Link>
    </div>
  );
}
