/**
 * PathStepper — design brief §3.2 / §4 (process status tracker).
 *
 * Horizontal stepper for process entities (Order, RFQ, Quotation, Claim,
 * Trial). Each step is one of:
 *   completed — past step, subdued green-ish
 *   current   — the doc's current step, accent-bordered + filled dot
 *   pending   — upcoming step, dashed
 *   skipped   — branched-around step (rare; used for cancelled/superseded)
 *
 * Skip on evergreen entities (Company, Product) — they don't have a
 * lifecycle.
 */

import type { CSSProperties, ReactElement } from 'react';

export type PathStepState = 'completed' | 'current' | 'pending' | 'skipped';

export interface PathStep {
  id: string;
  label: string;
  state: PathStepState;
  /** Optional sub-label (e.g. "by Anna", "12 Apr") */
  meta?: string;
}

interface PathStepperProps {
  steps: PathStep[];
  className?: string;
  ariaLabel?: string;
  dir?: 'ltr' | 'rtl';
}

export function PathStepper({
  steps,
  className = '',
  ariaLabel = 'Status',
  dir = 'ltr',
}: PathStepperProps) {
  if (steps.length === 0) return null;
  return (
    <nav
      aria-label={ariaLabel}
      dir={dir}
      className={`flex flex-wrap items-center gap-2 ${className}`}
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 8,
        padding: '8px 12px',
      }}
    >
      {steps.map((s, i) => (
        <span key={s.id} className="flex items-center gap-2">
          <Step step={s} />
          {i < steps.length - 1 && <Connector nextState={steps[i + 1]!.state} />}
        </span>
      ))}
    </nav>
  );
}

function Step({ step }: { step: PathStep }) {
  const dot = dotFor(step.state);
  return (
    <span className="inline-flex items-center gap-1.5">
      {dot}
      <span
        className="text-[12px]"
        style={{
          fontWeight: step.state === 'current' ? 600 : 500,
          color: colorFor(step.state),
          textDecoration: step.state === 'skipped' ? 'line-through' : 'none',
        }}
      >
        {step.label}
      </span>
      {step.meta && (
        <span className="text-[10.5px]" style={{ color: 'var(--text-3)' }}>
          · {step.meta}
        </span>
      )}
    </span>
  );
}

function dotFor(state: PathStepState): ReactElement {
  if (state === 'completed') {
    return (
      <span
        aria-hidden
        style={{
          width: 14, height: 14, borderRadius: 99,
          background: 'var(--tone-success-fg)',
          color: '#fff',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12l4 4 10-10" />
        </svg>
      </span>
    );
  }
  if (state === 'current') {
    return (
      <span
        aria-hidden
        style={{
          width: 14, height: 14, borderRadius: 99,
          border: '2px solid var(--accent)',
          background: 'var(--accent)',
          flexShrink: 0,
          boxShadow: '0 0 0 3px var(--accent-tint)',
        }}
      />
    );
  }
  if (state === 'skipped') {
    return (
      <span
        aria-hidden
        style={{
          width: 14, height: 14, borderRadius: 99,
          background: 'var(--bg-active)',
          flexShrink: 0,
        }}
      />
    );
  }
  // pending
  return (
    <span
      aria-hidden
      style={{
        width: 14, height: 14, borderRadius: 99,
        border: '1.5px dashed var(--border-strong)',
        background: 'transparent',
        flexShrink: 0,
      }}
    />
  );
}

function Connector({ nextState }: { nextState: PathStepState }) {
  const style: CSSProperties = {
    width: 28,
    height: 2,
    background:
      nextState === 'completed' || nextState === 'current'
        ? 'var(--tone-success-fg)'
        : 'var(--border-2)',
    borderRadius: 1,
    flexShrink: 0,
    opacity: nextState === 'completed' || nextState === 'current' ? 0.7 : 1,
  };
  return <span aria-hidden style={style} />;
}

function colorFor(state: PathStepState): string {
  if (state === 'current') return 'var(--text-1)';
  if (state === 'completed') return 'var(--text-2)';
  if (state === 'skipped') return 'var(--text-4)';
  return 'var(--text-3)';
}
