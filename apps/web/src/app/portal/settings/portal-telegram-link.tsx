'use client';
import { useEffect, useState } from 'react';
import { useLocale } from '@/components/providers';
import { Button } from '@/components/button';

type LinkStatus = { available: boolean; connected: boolean; legacy: boolean; chatId: string | null; expired: boolean; challenge: null | { id: string; state: string; candidateVersion: number; expiresAt: string; candidate: null | { displayName: string | null; username: string | null; chatId: string; userId: string } } };
export function PortalTelegramLink() {
  const { locale } = useLocale();
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = {
    en: { title: 'Telegram notifications', connect: 'Connect Telegram', open: 'Open Telegram', refresh: 'Check connection', confirm: 'Confirm this recipient', disconnect: 'Disconnect', pending: 'Open Telegram and press Start. Then check the connection here.', candidate: 'Confirm that this is your Telegram account:', connected: 'Connected recipient', legacy: 'Your previous Telegram connection must be verified again. Notifications are paused until you confirm the recipient. Employee messenger connections are unchanged.', expired: 'The connection request expired. Start again.', error: 'Could not update the connection. Refresh its status or try again.', unavailable: 'No verified connection. A configured bot is required to connect.', loading: 'Loading…' },
    ru: { title: 'Уведомления в Telegram', connect: 'Подключить Telegram', open: 'Открыть Telegram', refresh: 'Проверить подключение', confirm: 'Подтвердить этого получателя', disconnect: 'Отключить', pending: 'Откройте Telegram и нажмите Start. Затем проверьте подключение здесь.', candidate: 'Подтвердите, что это ваш аккаунт Telegram:', connected: 'Подключённый получатель', legacy: 'Прежнее подключение Telegram нужно подтвердить заново. До подтверждения получателя уведомления приостановлены. Подключения сотрудников не изменены.', expired: 'Срок запроса истёк. Начните заново.', error: 'Не удалось обновить подключение. Проверьте его статус или повторите попытку.', unavailable: 'Подтверждённого подключения нет. Для подключения нужен настроенный бот.', loading: 'Загрузка…' },
    he: { title: 'התראות Telegram', connect: 'חיבור Telegram', open: 'פתיחת Telegram', refresh: 'בדיקת החיבור', confirm: 'אישור הנמען הזה', disconnect: 'ניתוק', pending: 'פתחו Telegram ולחצו Start. לאחר מכן בדקו כאן את החיבור.', candidate: 'אשרו שזה חשבון ה-Telegram שלכם:', connected: 'נמען מחובר', legacy: 'יש לאמת מחדש את חיבור Telegram הקודם. ההתראות מושהות עד לאישור הנמען. חיבורי העובדים לא השתנו.', expired: 'בקשת החיבור פגה. התחילו מחדש.', error: 'לא ניתן לעדכן את החיבור. רעננו את המצב או נסו שוב.', unavailable: 'אין חיבור מאומת. נדרש בוט מוגדר כדי להתחבר.', loading: 'טוען…' },
  }[locale];
  async function load() {
    const response = await fetch('/api/portal/telegram/status', { cache: 'no-store', signal: AbortSignal.timeout(35000) });
    if (!response.ok) throw new Error('Unavailable');
    setStatus(await response.json() as LinkStatus);
  }
  useEffect(() => { let active = true; void fetch('/api/portal/telegram/status', { cache: 'no-store', signal: AbortSignal.timeout(35000) }).then(async response => { if (!response.ok) throw new Error('Unavailable'); const body = await response.json() as LinkStatus; if (active) setStatus(body); }).catch(() => { if (active) setFailed(true); }); return () => { active = false; }; }, []);
  async function act(action: 'start' | 'confirm' | 'disconnect' | 'status') {
    setBusy(true); setFailed(false);
    // Keep the exact displayed candidate. Never replace it silently before confirmation.
    const candidate = status?.challenge;
    try {
      if (action === 'status') { await load(); return; }
      const response = await fetch(`/api/portal/telegram/${action}`, { method: action === 'disconnect' ? 'DELETE' : 'POST', headers: { 'Content-Type': 'application/json' }, body: action === 'confirm' ? JSON.stringify({ challengeId: candidate?.id, candidateVersion: candidate?.candidateVersion }) : undefined, signal: AbortSignal.timeout(35000) });
      if (!response.ok) throw new Error('Unavailable');
      const body = await response.json() as { url?: string };
      setUrl(action === 'start' ? body.url ?? null : null);
      await load();
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  return <section aria-label={copy.title} style={{ marginBlock: 16, overflowWrap: 'anywhere' }}>
    <h3 style={{ fontSize: 14 }}>{copy.title}</h3>
    {status?.legacy && <p>{copy.legacy}</p>}
    {status?.connected ? <p>{copy.connected}: <bdi>{status.chatId}</bdi></p> : <p>{status?.expired ? copy.expired : status?.challenge ? copy.pending : status ? copy.unavailable : copy.loading}</p>}
    {status?.challenge?.candidate && <div style={{ padding: 12, border: '1px solid var(--border-1)', borderRadius: 8 }}>
      <p>{copy.candidate}</p><p><bdi>{status.challenge.candidate.displayName}</bdi> <bdi>{status.challenge.candidate.username ? `@${status.challenge.candidate.username}` : ''}</bdi></p>
      <p><bdi>{status.challenge.candidate.userId} / {status.challenge.candidate.chatId}</bdi></p>
      <Button type="button" disabled={busy} onClick={() => void act('confirm')}>{copy.confirm}</Button>
    </div>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBlock: 12 }}>
      {!status?.connected && <Button type="button" disabled={busy} onClick={() => void act('start')}>{copy.connect}</Button>}
      {url && <a href={url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', padding: 8 }}>{copy.open}</a>}
      <Button type="button" disabled={busy} onClick={() => void act('status')}>{copy.refresh}</Button>
      {(status?.connected || status?.legacy || status?.challenge) && <Button type="button" disabled={busy} onClick={() => void act('disconnect')}>{copy.disconnect}</Button>}
    </div>
    {failed && <p role="alert" style={{ color: 'var(--danger)' }}>{copy.error}</p>}
  </section>;
}
