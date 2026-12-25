'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel, fmtMoney, type Locale } from '@/lib/i18n';

/* Learning centre portal, for the two people who are not the student: a guardian sees only their own children (and the details only after
 * giving consent for that child); a teacher sees only their own classes, takes attendance and follows their pay. Both cards stay hidden for
 * an account that is neither (the server answers 404 for someone without a guardian or teacher record). */
type Msg = { ok: boolean; text: string } | null;
const pcall = <T,>(path: string, site: string | undefined, method = 'GET', body?: unknown) => api<T>(`/public/portal/learning${path}`, { method, body, site, scope: 'portal' });
const Alert = ({ m }: { m: Msg }) => (m ? <div className={`alert ${m.ok ? 'ok' : 'error'}`} role={m.ok ? 'status' : 'alert'}>{m.text}</div> : null);
const day = (d: unknown, locale: Locale) => (d ? new Date(`${String(d)}T00:00:00`).toLocaleDateString(intlTag(locale, 'date'), { weekday: 'short', day: 'numeric', month: 'short' }) : '');
const ATT = ['present', 'late', 'absent', 'excused'] as const;
const attTone = (s: unknown) => (s === 'present' ? 'ok' : s === 'late' || s === 'excused' ? 'warn' : s === 'absent' ? 'bad' : '');

interface Kid { studentId: string; name: string; relation?: string; primary: boolean; consent: boolean }
interface Child { student: { id: string; name: string }; attendance: { date: string; status: string }[]; upcoming: { date: string; startTime: string; endTime: string; kind: string }[];
  results: { kind: 'exam' | 'assignment'; title: string; score: number | null; passed?: boolean; status?: string }[]; courses: { title: string; progressPct: number; attendancePct: number | null; attended: number; missed: number }[];
  fees: { due: number; invoices: { code: string; total: number; paid: number; due: number; dueDate: string | null; status: string }[] } }

export function GuardianCard({ site, locale, currency }: { site?: string; locale: Locale; currency: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const money = (n: number) => fmtMoney(n, currency, locale);
  const [kids, setKids] = useState<Kid[] | null>(null); const [sel, setSel] = useState(''); const [c, setC] = useState<Child | null>(null); const [msg, setMsg] = useState<Msg>(null); const [busy, setBusy] = useState(false);
  const loadKids = useCallback(() => pcall<{ children: Kid[] }>('/guardian/children', site).then((r) => { setKids(r.data.children); setSel((s) => s || r.data.children[0]?.studentId || ''); }).catch(() => setKids([])), [site]);
  useEffect(() => { void loadKids(); }, [loadKids]);
  const kid = kids?.find((k) => k.studentId === sel);
  useEffect(() => { setC(null); if (!kid?.consent) return; pcall<Child>(`/guardian/children/${sel}`, site).then((r) => setC(r.data)).catch((e) => setMsg({ ok: false, text: (e as ApiError).message })); }, [sel, kid?.consent, site]);
  if (!kids?.length) return null;
  async function consent(v: boolean) { setBusy(true); setMsg(null); try { await pcall(`/guardian/children/${sel}/consent`, site, 'POST', { consent: v }); await loadKids(); setMsg({ ok: true, text: v ? t('سُجّلت موافقتك بتاريخ اليوم.', 'Your consent is recorded with today\'s date.') : t('سُحبت الموافقة.', 'Consent withdrawn.') }); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); } }
  const present = c ? c.attendance.filter((a) => a.status === 'present' || a.status === 'late').length : 0; const counted = c ? c.attendance.filter((a) => a.status !== 'excused').length : 0;
  return (
    <section className="card stack" aria-labelledby="guardian" data-testid="guardian-card"><h3 id="guardian">{t('أبنائي', 'My children')}</h3>
      <Alert m={msg} />
      {kids.length > 1 && <div className="row" role="tablist" style={{ flexWrap: 'wrap' }}>{kids.map((k) => <button key={k.studentId} role="tab" aria-selected={k.studentId === sel} className={`btn sm${k.studentId === sel ? ' primary' : ''}`} onClick={() => setSel(k.studentId)}>{k.name}</button>)}</div>}
      {kid && !kid.consent && <div className="stack"><p style={{ margin: 0 }}>{t(`لعرض حضور ودرجات ومصروفات ${kid.name} يحتاج المركز موافقتك على مشاركة بياناته معك.`, `To show ${kid.name}'s attendance, results and fees, the centre needs your consent to share them with you.`)}</p>
        <button className="btn primary" data-testid="give-consent" disabled={busy} onClick={() => void consent(true)}>{t('أوافق على مشاركة البيانات', 'I consent to sharing the details')}</button></div>}
      {kid?.consent && !c && <div role="status" aria-busy="true">{t('جارٍ التحميل…', 'Loading…')}</div>}
      {c && <>
        <div className="grid g3">
          <div className="card kpi"><span className="small muted">{t('نسبة الحضور', 'Attendance')}</span><b style={{ fontSize: '1.4rem' }} data-testid="child-attendance">{counted ? `${Math.round((present * 100) / counted)}%` : '—'}</b><span className="small muted">{t(`${present} من ${counted} حصة`, `${present} of ${counted} classes`)}</span></div>
          <div className="card kpi"><span className="small muted">{t('المستحق من الرسوم', 'Fees due')}</span><b style={{ fontSize: '1.4rem', color: c.fees.due > 0 ? 'var(--danger)' : undefined }} data-testid="child-due">{money(c.fees.due)}</b></div>
          <div className="card kpi"><span className="small muted">{t('الحصص القادمة (أسبوعان)', 'Next classes (2 weeks)')}</span><b style={{ fontSize: '1.4rem' }}>{c.upcoming.length}</b></div></div>
        {!!c.courses.length && <div className="stack"><b>{t('الكورسات', 'Courses')}</b>{c.courses.map((x, i) => <div key={i} className="row between small" style={{ flexWrap: 'wrap' }}><span>{x.title}</span><span>{t('التقدم', 'Progress')} {x.progressPct}% · {t('الحضور', 'Attendance')} {x.attendancePct == null ? '—' : `${x.attendancePct}%`}</span></div>)}</div>}
        <div className="stack"><b>{t('الحصص القادمة', 'Upcoming classes')}</b>{c.upcoming.length ? c.upcoming.slice(0, 8).map((u, i) => <div key={i} className="row between small"><span>{day(u.date, locale)}</span><span className="mono ltr">{u.startTime}–{u.endTime}</span></div>) : <p className="muted small" style={{ margin: 0 }}>{t('لا توجد حصص مجدولة.', 'No classes scheduled.')}</p>}</div>
        <div className="stack"><b>{t('آخر الحضور', 'Recent attendance')}</b><div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>{c.attendance.slice(0, 14).map((a, i) => <span key={i} className={`badge ${attTone(a.status)}`}>{day(a.date, locale)} · {enumLabel(a.status, locale)}</span>)}{!c.attendance.length && <span className="muted small">{t('لم يُسجّل حضور بعد.', 'No attendance yet.')}</span>}</div></div>
        <div className="stack"><b>{t('الدرجات والواجبات', 'Results')}</b>{c.results.length ? c.results.map((r, i) => <div key={i} className="row between small"><span><Icon name={r.kind === 'exam' ? 'pencil' : 'file'} size={16} /> {r.title}</span><span>{r.score == null ? enumLabel(String(r.status ?? ''), locale) : `${r.score}%`}{r.passed != null && <span className={`badge ${r.passed ? 'ok' : 'bad'}`} style={{ marginInlineStart: 6 }}>{r.passed ? t('ناجح', 'Passed') : t('لم ينجح', 'Not passed')}</span>}</span></div>) : <p className="muted small" style={{ margin: 0 }}>{t('لا توجد نتائج بعد.', 'No results yet.')}</p>}</div>
        {!!c.fees.invoices.length && <div className="stack"><b>{t('الفواتير', 'Invoices')}</b><div className="table-wrap"><table><thead><tr><th scope="col">{t('الفاتورة', 'Invoice')}</th><th scope="col">{t('الإجمالي', 'Total')}</th><th scope="col">{t('المتبقي', 'Due')}</th><th scope="col">{t('الاستحقاق', 'Due date')}</th></tr></thead>
          <tbody>{c.fees.invoices.map((f) => <tr key={f.code}><td className="mono">{f.code}</td><td>{money(f.total)}</td><td style={{ color: f.due > 0 ? 'var(--danger)' : undefined }}>{money(f.due)}</td><td>{f.dueDate ? day(f.dueDate, locale) : '—'}</td></tr>)}</tbody></table></div></div>}
        <button className="btn sm" style={{ alignSelf: 'start' }} disabled={busy} onClick={() => void consent(false)}>{t('سحب الموافقة', 'Withdraw consent')}</button>
      </>}
    </section>
  );
}

interface Cls { id: string; date: string; startTime: string; endTime: string; kind: string; status: string; group: string | null; student: string | null; room: string | null; students: { id: string; name: string }[]; attendance: Record<string, string> }
interface Payout { code: string; from: string; to: string; classes: number; attendees: number; total: number; status: string; paidAt: string | null }

export function TeacherCard({ site, locale, currency }: { site?: string; locale: Locale; currency: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const money = (n: number) => fmtMoney(n, currency, locale);
  const today = new Date().toISOString().slice(0, 10); const back = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  const [rows, setRows] = useState<Cls[] | null>(null); const [pay, setPay] = useState<Payout[]>([]); const [open, setOpen] = useState(''); const [msg, setMsg] = useState<Msg>(null); const [busy, setBusy] = useState('');
  const load = useCallback(() => pcall<Cls[]>(`/teacher/schedule?from=${back}`, site).then((r) => setRows(r.data)).catch(() => setRows([])), [site, back]);
  useEffect(() => { void load(); pcall<Payout[]>('/teacher/payouts', site).then((r) => setPay(r.data)).catch(() => undefined); }, [load, site]);
  if (!rows) return null; if (!rows.length && !pay.length) return null;
  async function mark(c: Cls, studentId: string, status: string) { setBusy(`${c.id}:${studentId}`); setMsg(null); try { await pcall(`/teacher/classes/${c.id}/attendance`, site, 'POST', { studentId, status }); setRows((rs) => rs!.map((x) => (x.id === c.id ? { ...x, attendance: { ...x.attendance, [studentId]: status } } : x))); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(''); } }
  async function held(c: Cls) { setBusy(c.id); setMsg(null); try { await pcall(`/teacher/classes/${c.id}/held`, site, 'POST'); setMsg({ ok: true, text: t('سُجّلت الحصة كمُنفّذة.', 'The class is marked as held.') }); await load(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(''); } }
  const upcoming = rows.filter((c) => c.date >= today); const past = rows.filter((c) => c.date < today).reverse();
  const row = (c: Cls) => { const marked = Object.keys(c.attendance).length; const canMark = c.date <= today && c.status !== 'cancelled'; return (
    <li key={c.id} className="stack" style={{ borderBottom: '1px solid var(--line, #e5e7eb)', paddingBottom: 8 }} data-testid={`class-${c.date}-${c.startTime}`}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span><b>{day(c.date, locale)}</b> <span className="mono ltr">{c.startTime}–{c.endTime}</span> · {c.group ?? c.student}{c.room ? ` · ${c.room}` : ''}</span>
        <span className="row" style={{ gap: 6 }}><span className={`badge ${c.status === 'held' ? 'ok' : c.status === 'cancelled' ? 'bad' : 'info'}`}>{enumLabel(c.status, locale)}</span>
          {canMark && <button className="btn sm" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? '' : c.id)}>{t(`الحضور (${marked}/${c.students.length})`, `Attendance (${marked}/${c.students.length})`)}</button>}
          {canMark && c.status === 'scheduled' && <button className="btn sm primary" disabled={busy === c.id} onClick={() => void held(c)}>{t('✓ تمت الحصة', '✓ Held')}</button>}</span></div>
      {open === c.id && <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: 6 }} data-testid="attendance-sheet">{c.students.map((s) => <li key={s.id} className="row between" style={{ flexWrap: 'wrap', gap: 6 }}><span>{s.name}</span>
        <span className="row" role="group" aria-label={s.name} style={{ gap: 4, flexWrap: 'wrap' }}>{ATT.map((a) => <button key={a} className={`btn sm${c.attendance[s.id] === a ? ' primary' : ''}`} aria-pressed={c.attendance[s.id] === a} disabled={busy === `${c.id}:${s.id}`} onClick={() => void mark(c, s.id, a)}>{enumLabel(a, locale)}</button>)}</span></li>)}</ul>}
    </li>); };
  return (
    <section className="card stack" aria-labelledby="teacher" data-testid="teacher-card"><h3 id="teacher">{t('حصصي', 'My classes')}</h3>
      <Alert m={msg} />
      <b>{t('القادمة (أسبوعان)', 'Coming up (2 weeks)')}</b>
      {upcoming.length ? <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{upcoming.map(row)}</ul> : <p className="muted small" style={{ margin: 0 }}>{t('لا توجد حصص قادمة.', 'No classes coming up.')}</p>}
      {!!past.length && <><b>{t('الأسبوع الماضي', 'Last week')}</b><ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{past.map(row)}</ul></>}
      {!!pay.length && <div className="stack"><b>{t('مستحقاتي', 'My pay')}</b><div className="table-wrap"><table><thead><tr><th scope="col">{t('الفترة', 'Period')}</th><th scope="col">{t('الحصص', 'Classes')}</th><th scope="col">{t('المبلغ', 'Amount')}</th><th scope="col">{t('الحالة', 'Status')}</th></tr></thead>
        <tbody>{pay.map((p) => <tr key={p.code}><td>{day(p.from, locale)} – {day(p.to, locale)}</td><td>{p.classes}</td><td>{money(p.total)}</td><td>{enumLabel(p.status, locale)}</td></tr>)}</tbody></table></div></div>}
    </section>
  );
}
