'use client';

import { useEffect, useRef } from 'react';
import {
  Chart,
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
} from 'chart.js';
import { useRouter } from 'next/navigation';

Chart.register(
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
);
export interface ChartSeries {
  label: string;
  links?: string[];
  values: (number | null)[];
}
export function ReportChart({
  title,
  labels,
  series,
  links,
  locale,
}: {
  title: string;
  labels: string[];
  series: ChartSeries[];
  links?: string[];
  locale: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const router = useRouter();
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const rtl = locale === 'he';
    const chart = new Chart(el, {
      type: 'bar',
      data: {
        labels,
        datasets: series.map((s, i) => ({
          label: s.label,
          data: s.values,
          backgroundColor: i ? '#8996aa' : '#4275dc',
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        locale,
        animation: false,
        plugins: {
          legend: { display: series.length > 1, rtl },
          tooltip: { rtl },
        },
        scales: { x: { reverse: rtl }, y: { beginAtZero: true } },
        onClick: (_event, items) => {
          const point = items[0];
          const href =
            point &&
            (series[point.datasetIndex]?.links?.[point.index] ??
              links?.[point.index]);
          if (href) router.push(href);
        },
      },
    });
    const theme = () => {
      const ink = getComputedStyle(el).color;
      chart.options.color = ink;
      for (const axis of Object.values(chart.options.scales ?? {}))
        if (axis) {
          axis.ticks = { ...axis.ticks, color: ink };
          axis.grid = { ...axis.grid, color: 'rgba(128,128,128,.18)' };
        }
      chart.update('none');
    };
    theme();
    const obs = new MutationObserver(theme);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    return () => {
      obs.disconnect();
      chart.destroy();
    };
  }, [title, labels, series, links, locale, router]);
  return (
    <figure className="min-w-0 rounded-input border border-border-1 bg-surface p-4 text-text-2">
      <figcaption className="mb-3 font-medium text-text-1">{title}</figcaption>
      <div className="relative h-64">
        <canvas ref={canvas} role="img" aria-label={title} />
      </div>
    </figure>
  );
}
