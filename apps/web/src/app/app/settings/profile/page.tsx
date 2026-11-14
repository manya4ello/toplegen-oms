'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Avatar } from '@/components/avatar';
import { processAvatar } from '@/lib/image-utils';
import { EmailSettingsView } from '../email/email-settings-view';

interface ProfileData {
  displayName: string;
  login: string;
  avatarUrl: string | null;
  position: string | null;
}

async function getProfile(): Promise<ProfileData> {
  const res = await fetch('/api/users/me/workspace', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load profile');
  const data = (await res.json()) as { user: ProfileData };
  return data.user;
}

async function saveProfile(patch: { displayName?: string; avatarUrl?: string | null; position?: string | null }) {
  const res = await fetch('/api/users/me/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    credentials: 'include',
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(err?.message ?? 'Failed to save');
  }
  return res.json();
}

const MAX_AVATAR_BYTES = 10 * 1024 * 1024; // 10MB before processing → becomes ~50KB WebP

export default function ProfileSettingsPage() {
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [position, setPosition] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getProfile()
      .then((p) => {
        setProfile(p);
        setDisplayName(p.displayName);
        setPosition(p.position ?? '');
        setAvatarUrl(p.avatarUrl);
      })
      .catch(() => setMessage({ type: 'err', text: 'Could not load profile.' }));
  }, []);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_AVATAR_BYTES) {
      setMessage({ type: 'err', text: 'Image must be under 10 MB.' });
      e.target.value = '';
      return;
    }

    void processAvatar(file)
      .then((dataUrl) => {
        setAvatarUrl(dataUrl);
        setMessage(null);
      })
      .catch(() => {
        const reader = new FileReader();
        reader.onload = () => { setAvatarUrl(reader.result as string); setMessage(null); };
        reader.readAsDataURL(file);
      });
  }, []);

  async function handleSave() {
    if (!displayName.trim()) {
      setMessage({ type: 'err', text: 'Display name cannot be empty.' });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      await saveProfile({ displayName: displayName.trim(), avatarUrl, position: position.trim() || null });
      setMessage({ type: 'ok', text: 'Profile saved.' });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save.' });
    } finally {
      setSaving(false);
    }
  }

  function handleRemoveAvatar() {
    setAvatarUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  if (!profile) {
    return (
      <main className="page-bg min-h-screen px-6 py-8">
        <div className="mx-auto max-w-xl pt-20 text-center text-sm text-text-3">Loading…</div>
      </main>
    );
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-xl gap-6">

        {/* Header */}
        <header className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Profile</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Profile settings</h1>
          <p className="mt-1 text-sm text-text-3">Your display name and avatar visible across the workspace.</p>
        </header>

        {/* Avatar section */}
        <article className="card-surface rounded-lg border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Avatar</p>
          <div className="mt-4 flex items-center gap-5">
            <Avatar name={displayName || profile.displayName} src={avatarUrl} size="xl" />
            <div className="grid gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
              >
                Upload photo
              </button>
              {avatarUrl && (
                <button
                  type="button"
                  onClick={handleRemoveAvatar}
                  className="rounded-full border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 transition hover:border-red-400 hover:bg-red-50 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300 dark:hover:bg-red-950/50"
                >
                  Remove photo
                </button>
              )}
              <p className="text-xs text-text-3">JPG, PNG or WebP · max 200 KB</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
          </div>
        </article>

        {/* Name section */}
        <article className="card-surface rounded-lg border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Display name</p>
          <div className="mt-4 grid gap-4">
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-2" htmlFor="displayName">
                Full name
              </label>
              <input
                id="displayName"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                placeholder="Your name"
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-2" htmlFor="position">
                Должность
              </label>
              <input
                id="position"
                type="text"
                value={position}
                onChange={(e) => setPosition(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                placeholder="Например: Менеджер по продажам"
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-3">
                Login
              </label>
              <p className="rounded-lg border border-border-1 bg-surface-2 px-4 py-2.5 text-sm text-text-3">
                {profile.login}
              </p>
            </div>
          </div>
        </article>

        <EmailSettingsView
          scope="personal"
          returnContext="personal-settings"
          embedded
        />

        {/* Save */}
        <div className="flex items-center justify-between">
          {message ? (
            <p className={`text-sm font-medium ${message.type === 'ok' ? 'text-emerald-700' : 'text-red-600'}`}>
              {message.text}
            </p>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>

      </section>
    </main>
  );
}
