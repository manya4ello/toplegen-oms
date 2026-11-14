'use client';

import { useEffect } from 'react';

/**
 * Generic keyboard shortcut hook — design brief §5.6.
 *
 * Two shortcut shapes are supported:
 *  - "single keys": "Escape", "/", "?", "j", "k", "Enter", "x", "c", "f"
 *  - "g-prefixed sequences": "g h", "g i", "g m" — second key follows `g`
 *    within 1 second.
 *
 * Modifier-prefixed combos use the standard form: "mod+k" (mod = ctrl on
 * Win/Linux, meta on Mac), "shift+enter", "alt+down".
 *
 * Handlers DO NOT fire while focus is in an input/textarea/contenteditable
 * (so users can type the same letters in fields without triggering nav).
 */

type Handler = (e: KeyboardEvent) => void;
export type ShortcutMap = Record<string, Handler>;

const G_PREFIX_TIMEOUT_MS = 1000;

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (t.getAttribute('role') === 'textbox') return true;
  return false;
}

function matchesCombo(e: KeyboardEvent, combo: string): boolean {
  const parts = combo.toLowerCase().split('+').map((p) => p.trim());
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);

  const wantMod = mods.includes('mod');
  const wantCtrl = mods.includes('ctrl');
  const wantMeta = mods.includes('meta');
  const wantShift = mods.includes('shift');
  const wantAlt = mods.includes('alt');

  // mod = ctrl OR meta depending on platform; we accept either
  const hasModKey = e.ctrlKey || e.metaKey;
  if (wantMod && !hasModKey) return false;
  if (wantCtrl && !e.ctrlKey) return false;
  if (wantMeta && !e.metaKey) return false;
  if (wantShift !== e.shiftKey) return false;
  if (wantAlt !== e.altKey) return false;

  // For non-mod keys, require no extraneous modifier
  if (!wantMod && !wantCtrl && !wantMeta) {
    if (e.ctrlKey || e.metaKey) return false;
  }

  if (!key) return false;
  if (e.key.toLowerCase() === key) return true;
  // Special handling for "?" which on most layouts is shift+/ — match either
  if (key === '?' && e.key === '?') return true;
  return false;
}

export function useKeyboardShortcuts(map: ShortcutMap, enabled = true) {
  useEffect(() => {
    if (!enabled) return;

    let waitingForG = false;
    let gTimer: number | null = null;

    function clearG() {
      waitingForG = false;
      if (gTimer !== null) {
        window.clearTimeout(gTimer);
        gTimer = null;
      }
    }

    function onKeyDown(e: KeyboardEvent) {
      if (isTypingTarget(e.target)) return;

      // g-prefix sequences ("g h", "g i", ...)
      if (waitingForG) {
        const combo = `g ${e.key.toLowerCase()}`;
        const handler = map[combo];
        clearG();
        if (handler) {
          e.preventDefault();
          handler(e);
        }
        return;
      }

      // Start a g-prefix sequence — only if user has g-bindings AND no modifiers
      if (
        e.key === 'g' &&
        !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
        Object.keys(map).some((k) => k.startsWith('g '))
      ) {
        waitingForG = true;
        gTimer = window.setTimeout(clearG, G_PREFIX_TIMEOUT_MS);
        e.preventDefault();
        return;
      }

      // Single-key + modifier-prefixed bindings
      for (const [combo, handler] of Object.entries(map)) {
        if (combo.startsWith('g ')) continue;
        if (matchesCombo(e, combo)) {
          e.preventDefault();
          handler(e);
          return;
        }
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      clearG();
    };
  }, [map, enabled]);
}
