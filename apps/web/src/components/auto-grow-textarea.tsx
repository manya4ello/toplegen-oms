'use client';

import { useEffect, useRef, type TextareaHTMLAttributes } from 'react';
import { autoGrowHeight } from './auto-grow-height';

/**
 * A note field that is as tall as the note in it.
 *
 * Reported on the RFQ card and on the quotation: the box was two lines with
 * resizing switched off, and a real note — customer, supplier, manufacturer
 * link, prices and margin, the source it came from — showed two sentences at a
 * time through a slot the reader had to scroll inside and could not enlarge.
 * Editing meant working blind.
 *
 * It grows with its content up to a ceiling and scrolls after that, so a
 * pathological note cannot push the save button off the screen. Dragging is
 * left enabled: the ceiling is a default, not a rule about what somebody is
 * allowed to see.
 */
export function AutoGrowTextarea({
  value,
  minRows = 3,
  maxRows = 16,
  className = '',
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'> & {
  value: string;
  minRows?: number;
  maxRows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Collapse first: scrollHeight of an already-tall box only ever grows.
    element.style.height = 'auto';
    const lineHeight =
      Number.parseFloat(window.getComputedStyle(element).lineHeight) || 20;
    const { height, overflowY } = autoGrowHeight({
      scrollHeight: element.scrollHeight,
      lineHeight,
      minRows,
      maxRows,
    });
    element.style.height = `${height}px`;
    element.style.overflowY = overflowY;
  }, [value, minRows, maxRows]);

  return (
    <textarea
      ref={ref}
      value={value}
      rows={minRows}
      className={`resize-y ${className}`}
      {...rest}
    />
  );
}
