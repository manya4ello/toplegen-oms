import {
  metricCodeLabel,
  unavailableReasonText,
} from './capture-metric-copy';

describe('BUG-190/BUG-192 machine codes never reach the reader', () => {
  it('names every metric the capture layer emits, in every locale', () => {
    const codes = [
      'capture_completeness_rate',
      'control_coverage_rate',
      'escaped_work_rate',
      'manager_intervention_rate',
      'time_to_control_p50_ms',
      'uncontrolled_delay_p90_ms',
    ];

    for (const locale of ['ru', 'en', 'he'] as const) {
      for (const code of codes) {
        const label = metricCodeLabel(code, locale);
        expect(label).not.toBe(code);
        expect(label).not.toMatch(/_/);
      }
    }
  });

  it('explains every unavailable reason the capture layer emits', () => {
    const reasons = [
      'no_actionable_records',
      'no_controlled_samples',
      'no_eligible_measurement_data',
      'no_traceable_source_coverage',
      'no_uncontrolled_samples',
    ];

    for (const locale of ['ru', 'en', 'he'] as const) {
      for (const reason of reasons) {
        const text = unavailableReasonText(reason, locale);
        expect(text).not.toBe(reason);
        expect(text).not.toMatch(/_/);
      }
    }
  });

  it('falls back to the raw code rather than hiding something new', () => {
    expect(metricCodeLabel('brand_new_metric', 'en')).toBe('brand_new_metric');
    expect(unavailableReasonText('brand_new_reason', 'en')).toBe(
      'brand_new_reason',
    );
  });

  it('treats an absent reason as nothing to show', () => {
    expect(unavailableReasonText(null, 'en')).toBeNull();
    expect(unavailableReasonText('   ', 'en')).toBeNull();
  });
});
