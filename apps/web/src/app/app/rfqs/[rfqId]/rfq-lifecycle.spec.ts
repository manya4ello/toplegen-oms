import { rfqLifecycleSteps, rfqStatusChoices } from './rfq-lifecycle';

const labels: Record<string, string> = {
  new: 'New',
  under_review: 'Under Review',
  sourcing: 'Sourcing',
  in_progress: 'In Progress',
  response_received: 'Supplier quote received',
  response_sent: 'Response Sent',
  quoted: 'Quoted to customer',
  waiting_customer: 'Waiting for Customer',
  converted: 'Converted',
  lost: 'Lost',
  closed: 'Closed',
  cancelled: 'Cancelled',
  unresolved: 'Unresolved',
};

describe('RFQ status tracker (FEAT-140)', () => {
  it('draws the path the business actually describes', () => {
    expect(rfqLifecycleSteps('new', labels).map((step) => step.id)).toEqual([
      'new',
      'under_review',
      'response_received',
      'quoted',
      'converted',
    ]);
  });

  it('marks what is done, where we are, and what is ahead', () => {
    expect(
      rfqLifecycleSteps('response_received', labels).map((step) => step.state),
    ).toEqual(['completed', 'completed', 'current', 'pending', 'pending']);
  });

  it('places sourcing and work-in-progress inside "under review"', () => {
    for (const status of ['sourcing', 'in_progress']) {
      const current = rfqLifecycleSteps(status, labels).find(
        (step) => step.state === 'current',
      );
      expect(current?.id).toBe('under_review');
      expect(current?.meta).toBe(labels[status]);
    }
  });

  it('places waiting-for-customer inside "quoted" and still names it', () => {
    const current = rfqLifecycleSteps('waiting_customer', labels).find(
      (step) => step.state === 'current',
    );
    expect(current?.id).toBe('quoted');
    expect(current?.meta).toBe('Waiting for Customer');
  });

  it('does not label a stage with its own name', () => {
    const current = rfqLifecycleSteps('quoted', labels).find(
      (step) => step.state === 'current',
    );
    expect(current?.meta).toBeUndefined();
  });

  it('treats a loss as the other outcome, with the path to it completed', () => {
    const steps = rfqLifecycleSteps('lost', labels);

    expect(steps.map((step) => step.state)).toEqual([
      'completed',
      'completed',
      'completed',
      'completed',
      'current',
    ]);
    expect(steps.at(-1)?.id).toBe('lost');
  });

  it('does not claim progress for a chain that was abandoned', () => {
    for (const status of ['cancelled', 'closed', 'unresolved']) {
      const steps = rfqLifecycleSteps(status, labels);
      // The status does not say how far it got, so nothing is ticked off.
      expect(steps.slice(0, -1).every((step) => step.state === 'skipped')).toBe(
        true,
      );
      expect(steps.at(-1)).toMatchObject({ id: status, state: 'current' });
    }
  });

  it('leaves an unknown status unplaced rather than guessing', () => {
    expect(
      rfqLifecycleSteps('something_new', labels).every(
        (step) => step.state === 'pending',
      ),
    ).toBe(true);
  });

  it('falls back to the raw value when a label is missing', () => {
    expect(rfqLifecycleSteps('new', {})[0]!.label).toBe('new');
  });
});

describe('RFQ status choices (FEAT-140)', () => {
  it('offers exactly one step forward along the path', () => {
    expect(rfqStatusChoices('new').advance).toBe('under_review');
    expect(rfqStatusChoices('under_review').advance).toBe('response_received');
    expect(rfqStatusChoices('response_received').advance).toBe('quoted');
    expect(rfqStatusChoices('quoted').advance).toBe('converted');
  });

  it('advances a sub-status to the next stage, not sideways to its own', () => {
    // "In progress" is part of under review; moving on means a supplier quote.
    expect(rfqStatusChoices('in_progress').advance).toBe('response_received');
    expect(rfqStatusChoices('sourcing').advance).toBe('response_received');
    expect(rfqStatusChoices('waiting_customer').advance).toBe('converted');
  });

  it('does not offer a loss before there was anything to lose', () => {
    expect(rfqStatusChoices('new').endings).not.toContain('lost');
    expect(rfqStatusChoices('under_review').endings).not.toContain('lost');
    expect(rfqStatusChoices('response_received').endings).toContain('lost');
    expect(rfqStatusChoices('quoted').endings).toContain('lost');
  });

  it('lets the chain be ended at any live step', () => {
    for (const status of ['new', 'under_review', 'sourcing', 'quoted']) {
      const endings = rfqStatusChoices(status).endings;
      expect(endings).toContain('cancelled');
      expect(endings).toContain('unresolved');
    }
  });

  it('offers nothing once the request has finished', () => {
    for (const status of ['converted', 'lost', 'cancelled', 'closed', 'unresolved']) {
      expect(rfqStatusChoices(status)).toEqual({ advance: null, endings: [] });
    }
  });

  it('will not invent a forward move for a status it does not know', () => {
    expect(rfqStatusChoices('something_new')).toEqual({
      advance: null,
      endings: ['cancelled', 'unresolved'],
    });
  });

  it('never offers the status the request is already in', () => {
    for (const status of ['new', 'under_review', 'response_received', 'quoted']) {
      const { advance, endings } = rfqStatusChoices(status);
      expect(advance).not.toBe(status);
      expect(endings).not.toContain(status);
    }
  });
});
