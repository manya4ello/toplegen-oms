import { BadRequestException } from '@nestjs/common';
import { parseDate, type AnalyticsQuery } from './trade-analytics.service';
import type { MeetingPeriod, MeetingWindow } from './meeting-report.types';

export const MEETING_TIME_ZONE = 'Asia/Jerusalem';
const meetingDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: MEETING_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});
function iso(date: Date): string {
  const timestamp = date.toISOString();
  if (timestamp.startsWith('+') || timestamp.startsWith('-')) {
    throw new BadRequestException('Selected range is outside the supported calendar');
  }
  return timestamp.slice(0, 10);
}

export function localMeetingDay(timestamp: Date): string {
  const parts = new Map(meetingDay.formatToParts(timestamp).map(part => [part.type, part.value]));
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`;
}

function startAndNext(anchor: Date, period: MeetingPeriod): [Date, Date] {
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  if (period === 'week') {
    const first = new Date(anchor);
    first.setUTCDate(first.getUTCDate() - first.getUTCDay());
    const next = new Date(first);
    next.setUTCDate(next.getUTCDate() + 7);
    return [first, next];
  }
  const offset = period === 'year' ? 0 : period === 'quarter' ? month - (month % 3) : month;
  const months = period === 'year' ? 12 : period === 'quarter' ? 3 : 1;
  const first = new Date(anchor);
  first.setUTCFullYear(year, offset, 1);
  const next = new Date(first);
  next.setUTCMonth(offset + months, 1);
  return [first, next];
}

function before(date: Date): Date {
  const day = new Date(date);
  day.setUTCDate(day.getUTCDate() - 1);
  return day;
}

export function meetingPeriod(query: AnalyticsQuery, now = new Date()): {
  period: MeetingPeriod; anchor: string; includeUat: boolean; current: MeetingWindow; previous: MeetingWindow;
} {
  const period = query.period ?? 'week';
  if (period !== 'week' && period !== 'month' && period !== 'quarter' && period !== 'year') {
    throw new BadRequestException('period must be week, month, quarter or year');
  }
  if (query.includeUat !== undefined && query.includeUat !== 'true' && query.includeUat !== 'false') {
    throw new BadRequestException('includeUat must be true or false');
  }
  const anchor = parseDate(query.anchor ?? localMeetingDay(now));
  const date = new Date(`${anchor}T00:00:00.000Z`);
  const [start, next] = startAndNext(date, period);
  const [previous] = startAndNext(before(start), period);
  return {
    period, anchor, includeUat: query.includeUat === 'true',
    current: { from: iso(start), to: iso(before(next)) },
    previous: { from: iso(previous), to: iso(before(start)) },
  };
}
