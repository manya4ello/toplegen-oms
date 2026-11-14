// Compact relative time formatter: "5m", "2h", "1d", "3w".
// Used by lifecycle pulse and recent audit rows where we want narrow columns.

export function timeAgo(iso: string, now: Date = new Date()): string {
  const then = new Date(iso).getTime();
  const seconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 4) return `${weeks}w`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

export function formatDelta(delta: number, deltaPct: number | null): string {
  if (delta === 0) return '±0';
  const sign = delta > 0 ? '+' : '−';
  if (deltaPct !== null) {
    return `${sign}${Math.abs(deltaPct)}%`;
  }
  return `${sign}${formatNumber(Math.abs(delta))}`;
}

export function deltaTone(delta: number, invert = false): 'success' | 'critical' | 'neutral' {
  if (delta === 0) return 'neutral';
  const positive = delta > 0;
  const isGood = invert ? !positive : positive;
  return isGood ? 'success' : 'critical';
}

// FEAT-097 — short binary-prefix byte formatter. We pick the largest unit where
// the value stays ≥ 1, then keep one decimal under 10 (e.g. 6.8 GB) and round
// otherwise (e.g. 68 GB, 4 TB). Negative inputs are clamped to 0.
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  const rounded = n < 10 && i > 0 ? Math.round(n * 10) / 10 : Math.round(n);
  return `${rounded} ${units[i]}`;
}
