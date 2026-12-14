'use client';
import { useState } from 'react';
import { ApiError } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { useApp } from './AppShell';

/** Small helpers shared by the clinic screens (today, patient file, inbox, dental, booking, reports). Arabic first, English on toggle. */
export function useMed() {
  const app = useApp(); const ar = app.locale === 'ar';
  const t = (a: string, e: string) => (ar ? a : e);
  const ev = (entity: string, field: string, v: unknown) => (v === null || v === undefined || v === '' ? '—' : enumLabel(String(v), app.locale, app.entity(entity)?.fields[field] as never));
  const name = (e: string, id: unknown) => app.refTitle(e, id as string);
  return { app, ar, t, ev, name };
}
export type Msg = { ok: boolean; text: string } | null;
export function useMsg() {
  const [msg, setMsg] = useState<Msg>(null);
  return { msg, ok: (text: string) => setMsg({ ok: true, text }), fail: (e: unknown) => setMsg({ ok: false, text: e instanceof ApiError ? e.message : String((e as Error)?.message ?? e) }), clear: () => setMsg(null) };
}
export function MsgBox({ msg }: { msg: Msg }) { return msg ? <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role="alert">{msg.text}</div> : null; }
export const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const toneOf = (status: string) => (/completed|paid|approved|done|fitted|final/.test(status) ? 'ok' : /cancel|reject|no_show/.test(status) ? 'bad' : /arrived|in_progress|pending|sent|waiting/.test(status) ? 'warn' : 'info');
