/**
 * OrderPipeline — 6-step horizontal status pipeline for sales orders.
 *
 * Each step renders as a 22px circle marker with state-driven styling:
 *   done    — filled accent dot with white check icon
 *   active  — outlined ring with filled inner dot
 *   pending — empty grey ring
 *   overdue — red ring with alert icon
 * Connectors between markers are tinted green between consecutive done
 * steps and grey otherwise.
 *
 * From handoff Brief 7 (customer portal Order detail). Reused in tenant
 * workspace order detail in later phase.
 */

import { Icon } from './icon';

export type PipelineStepState = 'done' | 'active' | 'pending' | 'overdue';

export interface PipelineStep {
  label: string;
  state: PipelineStepState;
  hint?: string | null;
}

interface OrderPipelineProps {
  steps: PipelineStep[];
}

export function OrderPipeline({ steps }: OrderPipelineProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 0, marginTop: 8 }}>
      {steps.map((step, i) => {
        const dotColor = stateToColor(step.state);
        const nextDone = i < steps.length - 1 && steps[i + 1]?.state === 'done';
        const thisDone = step.state === 'done';
        const connectorActive = thisDone && nextDone;

        return (
          <div
            key={i}
            style={{
              flex: i < steps.length - 1 ? 1 : 0,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 90,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 99,
                  background: step.state === 'done' ? dotColor : 'var(--bg-surface)',
                  border: `1.5px solid ${dotColor}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: step.state === 'done' ? '#fff' : dotColor,
                  flexShrink: 0,
                }}
              >
                {step.state === 'done' && <Icon name="check" size={11} />}
                {step.state === 'active' && (
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 99,
                      background: dotColor,
                    }}
                  />
                )}
                {step.state === 'overdue' && <Icon name="alert" size={10} />}
              </span>
              {i < steps.length - 1 && (
                <span
                  style={{
                    flex: 1,
                    height: 1.5,
                    background: connectorActive ? 'var(--tone-success-fg)' : 'var(--border-2)',
                    marginInline: 4,
                  }}
                />
              )}
            </div>
            <div style={{ marginTop: 6, paddingInlineEnd: 8 }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: step.state === 'active' || step.state === 'overdue' ? 600 : 500,
                  color: step.state === 'pending' ? 'var(--text-3)' : 'var(--text-1)',
                }}
              >
                {step.label}
              </div>
              {step.hint && (
                <div
                  style={{
                    fontSize: 10.5,
                    color: step.state === 'overdue' ? 'var(--tone-critical-fg)' : 'var(--text-3)',
                    fontWeight: step.state === 'overdue' ? 600 : 400,
                    marginTop: 2,
                  }}
                >
                  {step.hint}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function stateToColor(state: PipelineStepState): string {
  switch (state) {
    case 'done':
      return 'var(--tone-success-fg)';
    case 'active':
      return 'var(--tone-info-fg)';
    case 'overdue':
      return 'var(--tone-critical-fg)';
    case 'pending':
    default:
      return 'var(--text-4)';
  }
}
