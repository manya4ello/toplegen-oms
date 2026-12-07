/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { dict } from '@/lib/i18n';
import type { ControlledWorkDetail } from '@/lib/domain';
import { isBulkCompletable } from '../../my-work/is-bulk-completable';
import { QualityActionPanel } from './quality-action-panel';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en', t: dict.en }) }));

const task = {
  id: 'task-1', controlVersion: 1, sourceType: 'manual', status: 'in_progress', canManageCorrectiveAction: true, canReviewCorrectiveAction: true,
  history: [], correctiveAction: { revision: 2, phase: 'planned', sourceKind: 'software_defect', reference: 'DEF-1',
    label: 'DEF-1', customerImpact: 'Delayed report', containment: 'Restored previous version',
    plan: { cause: 'Partial data', similarCases: 'Reviewed preceding ten', measure: 'Validate input',
      criterion: 'Ten correct reports' } },
} as unknown as ControlledWorkDetail;

it('requires a dated follow-up when there are too few observations', () => {
  const save = jest.fn();
  render(<QualityActionPanel task={task} saving={false} onSave={save} />);
  expect(screen.getByText('Ten correct reports')).toBeTruthy();
  expect(isBulkCompletable(task)).toBe(false);
  fireEvent.change(screen.getByLabelText('Observed result and evidence'), { target: { value: 'Three reports available' } });
  fireEvent.change(screen.getByLabelText('Next verification deadline'), { target: { value: '2099-10-10' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'I reviewed the original external record' }));
  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  expect(save).toHaveBeenCalledWith({ action: 'verify', revision: 2, outcome: 'insufficient',
    observation: 'Three reports available', nextDueDate: '2099-10-10', sourceReviewed: true });
});

it('shows the existing assessment to a reader without a mutation control', () => {
  render(<QualityActionPanel task={{ ...task, canManageCorrectiveAction: false }} saving={false} onSave={jest.fn()} />);
  expect(screen.getByText('Ten correct reports')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
});

it('shows recurrence evidence and carries the promised review date into rework', () => {
  const save = jest.fn();
  const record = task.correctiveAction!;
  const { rerender } = render(<QualityActionPanel task={task} saving={false} onSave={save} />);
  fireEvent.change(screen.getByLabelText('Verification outcome'), { target: { value: 'ineffective' } });
  const review = { outcome: 'ineffective' as const, observation: 'One report omitted its last page',
    at: '2099-10-01T00:00:00.000Z', actorId: 'reviewer', actorName: 'Quality reviewer' };
  const rework = { ...task, dueDate: '2099-10-10T00:00:00.000Z', correctiveAction: { ...record, revision: 3, phase: 'rework' as const, review } };
  rerender(<QualityActionPanel task={rework} saving={false} onSave={save} />);
  expect(screen.getByRole('heading', { name: 'Latest verification · Problem persists' })).toBeTruthy();
  expect(screen.getByText(review.observation).closest('details')).toBeNull();
  expect((screen.getByLabelText('Verification deadline') as HTMLInputElement).value).toBe('2099-10-10');
  fireEvent.change(screen.getByLabelText('Action taken'), { target: { value: 'Validate the last page before publishing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  expect(save).toHaveBeenCalledWith({ action: 'plan', revision: 3, ...record.plan,
    measure: 'Validate the last page before publishing', dueDate: '2099-10-10' });

  rerender(<QualityActionPanel task={{ ...rework, correctiveAction: { ...record, revision: 4, review } }} saving={false} onSave={save} />);
  expect((screen.getByLabelText('Verification outcome') as HTMLSelectElement).value).toBe('insufficient');
});
