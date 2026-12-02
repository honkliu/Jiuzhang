import { useEffect, useState } from 'react';
import { translations } from '@/i18n/LanguageContext';
import { ApiError } from './api';

/**
 * Display-time helpers for Mirror of Life. All strings live in KanKan's LanguageContext (`mol.*`
 * keys); the server speaks English for errors, and those are mapped back to keys here.
 */
export type T = (key: string) => string;
type Vars = Record<string, string | number>;

export function fmt(s: string, vars: Vars): string {
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export function tf(t: T, key: string, vars: Vars): string {
  return fmt(t(key), vars);
}

let index: Map<string, string> | null = null;

/** The key of a server message (exact English match), else the text itself. */
export function serverText(t: T, s: string | null | undefined): string {
  if (!s) return s ?? '';
  if (s.startsWith('mol.') && s in translations.en) return t(s);
  if (!index) {
    index = new Map();
    for (const [key, en] of Object.entries(translations.en)) {
      if (key.startsWith('mol.') || key.startsWith('common.')) index.set(en, key);
    }
  }
  const key = index.get(s);
  return key ? t(key) : s;
}

export function errText(t: T, e: unknown, fallbackKey: string): string {
  return e instanceof ApiError ? serverText(t, e.message) : t(fallbackKey);
}

export function errRaw(e: unknown, fallbackKey: string): string {
  return e instanceof ApiError ? e.message : fallbackKey;
}

/** A category label (`mol.category.office`), falling back to the raw key segment. */
export function categoryText(t: T, category: string): string {
  return t(`mol.category.${category}`);
}

/** An action label (`mol.action.coffee`), falling back to the server's English label. */
export function actionText(t: T, key: string, fallback: string): string {
  const k = `mol.action.${key}`;
  const v = t(k);
  return v === k ? fallback : v;
}

/** A reflection sentence from its server-provided kind and values. */
export function reflectionText(t: T, line: { kind: string; count: number; name?: string | null; action?: string | null } | null | undefined): string {
  if (!line) return '';
  return tf(t, `mol.reflection.${line.kind}`, {
    count: line.count,
    name: line.name ?? '',
    action: line.action ?? ''
  });
}

// ------------------------------------------------------------------- toast
type Listener = (message: string) => void;
const listeners = new Set<Listener>();

export function toast(message: string): void {
  for (const l of listeners) l(message);
}

export function Toast() {
  const [message, setMessage] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const listener: Listener = (m) => {
      setMessage(m);
      setVisible(true);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => setVisible(false), 2800);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  if (!message) return null;
  return <div className={'mol-toast' + (visible ? ' show' : '')} role="status">{message}</div>;
}