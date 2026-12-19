'use client';
import { amountStep, minorToNumber, parseAmount } from '@codela/shared/src/money';
import { useState } from 'react';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useAsync, type Rec } from '@/components/app/AppShell';
import { MsgBox, useMed, useMsg } from '@/components/app/medical-ui';
import { MONEY_PAGES } from '@/lib/money-pages';

interface Item { id: string; code: string; kind: string; dueDate: string; amount: number; paidAmount: number; remaining: number; status: string; clientName: string | null; daysLate: number }
interface Board { scope: string; items: Item[]; total: number; capped: boolean }
const METHODS = ['cash', 'bank_transfer', 'cheque', 'card', 'instapay'];

/** Collections: overdue and upcoming instalments with the client and the amount still owed; collect in parts; build a schedule for a deal or a contract. */
export default function Collections() {
  const { app, t } = useMed(); const { msg, ok, fail, clear } = useMsg(); const [scope, setScope] = useState<'overdue' | 'upcoming'>('overdue');
  const board = useAsync(() => api<Board>(`/tenant/realestate/collections?scope=${scope}&days=30`).then((r) => r.data), [scope]);
  if (!app.can('installments.read')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية عرض الأقساط.', 'You cannot view instalments.')}</div>;
  if (board.error) return <ErrorBox error={board.error} retry={board.reload} />; if (!board.data) return <Loading />;
  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t(...MONEY_PAGES['/app/collections'])}</h1>
      <div className="row"><button className={`btn sm${scope === 'overdue' ? ' primary' : ''}`} aria-pressed={scope === 'overdue'} onClick={() => setScope('overdue')}>{t('متأخرة', 'Overdue')}</button><button className={`btn sm${scope === 'upcoming' ? ' primary' : ''}`} aria-pressed={scope === 'upcoming'} onClick={() => setScope('upcoming')}>{t('مستحقة خلال 30 يومًا', 'Due in 30 days')}</button>
        <span className="badge info">{t('الإجمالي', 'Total')}: {app.money(board.data.total)}</span></div>
      <MsgBox msg={msg} />
      {board.data.capped && <div className="alert warn" role="status">{t('تظهر أول 200 قسط فقط.', 'Only the first 200 instalments are shown.')}</div>}
      {!board.data.items.length ? <div className="card"><p className="muted">{scope === 'overdue' ? t('لا توجد أقساط متأخرة. 🎉', 'No overdue instalments. 🎉') : t('لا توجد أقساط قادمة.', 'Nothing due soon.')}</p></div> : (
        <div className="table-wrap"><table><thead><tr><th scope="col">{t('القسط', 'Instalment')}</th><th scope="col">{t('العميل', 'Client')}</th><th scope="col">{t('الاستحقاق', 'Due')}</th><th scope="col">{t('المتبقي', 'Remaining')}</th>{scope === 'overdue' && <th scope="col">{t('التأخير', 'Late')}</th>}<th scope="col">{t('تحصيل', 'Collect')}</th></tr></thead>
          <tbody>{board.data.items.map((i) => <Row key={i.id} i={i} scope={scope} can={app.can('installments.create')} onDone={(m) => { ok(m); board.reload(); }} onError={fail} clear={clear} />)}</tbody></table></div>)}
      {app.can('installments.create') && <Schedule onDone={(m) => { ok(m); board.reload(); }} onError={fail} clear={clear} />}
    </>
  );
}

function Row({ i, scope, can, onDone, onError, clear }: { i: Item; scope: string; can: boolean; onDone: (m: string) => void; onError: (e: unknown) => void; clear: () => void }) {
  const { app, t, ev } = useMed(); const [amt, setAmt] = useState(''); const [method, setMethod] = useState('cash');
  async function pay() { clear(); try { await api('/tenant/p/installmentPayment', { method: 'POST', body: { installmentId: i.id, amount: amt ? parseAmount(amt, app.currency) : i.remaining, method } }); setAmt(''); onDone(t('تم تسجيل التحصيل.', 'Collection recorded.')); } catch (e) { onError(e); } }
  return <tr><td><b>{i.code}</b><br /><span className="small muted">{ev('installment', 'kind', i.kind)}{i.status === 'partial' ? ` · ${ev('installment', 'status', 'partial')}` : ''}</span></td><td>{i.clientName ?? '—'}</td><td className="mono">{i.dueDate}</td><td>{app.money(i.remaining)}</td>{scope === 'overdue' && <td><span className="badge bad">{t(`${i.daysLate} يوم`, `${i.daysLate} d`)}</span></td>}
    <td>{can && <div className="row" style={{ gap: 4 }}><input type="number" min={0} step={amountStep(app.currency)} value={amt} placeholder={String(minorToNumber(i.remaining, app.currency))} onChange={(e) => setAmt(e.target.value)} aria-label={t('المبلغ', 'Amount')} style={{ width: 100 }} />
      <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label={t('الطريقة', 'Method')} style={{ width: 'auto' }}>{METHODS.map((m) => <option key={m} value={m}>{ev('installmentPayment', 'method', m)}</option>)}</select><button className="btn primary sm" onClick={pay}>{t('تحصيل', 'Collect')}</button></div>}</td></tr>;
}

function Schedule({ onDone, onError, clear }: { onDone: (m: string) => void; onError: (e: unknown) => void; clear: () => void }) {
  const { app, t } = useMed(); const [kind, setKind] = useState<'deal' | 'contract'>('deal'); const [target, setTarget] = useState(''); const [down, setDown] = useState('0'); const [count, setCount] = useState('12'); const [every, setEvery] = useState('1'); const [first, setFirst] = useState('');
  const list = useAsync(() => api<Rec[]>(kind === 'deal' ? '/tenant/p/saleDeal?pageSize=100' : '/tenant/p/rentalContract?pageSize=100&status=active').then((r) => r.data), [kind]);
  async function go() { clear(); try { await api('/tenant/realestate/schedule', { method: 'POST', body: kind === 'deal' ? { dealId: target, downPayment: parseAmount(down || 0, app.currency), count: Number(count), everyMonths: Number(every), ...(first ? { firstDueDate: first } : {}) } : { contractId: target } }); setTarget(''); onDone(t('تم إنشاء جدول الأقساط.', 'Instalment schedule created.')); } catch (e) { onError(e); } }
  return (
    <section className="card stack"><h3 style={{ margin: 0 }}>{t('إنشاء جدول أقساط', 'Create an instalment schedule')}</h3>
      <div className="row"><button className={`btn sm${kind === 'deal' ? ' primary' : ''}`} onClick={() => setKind('deal')}>{t('صفقة بيع', 'Sale deal')}</button><button className={`btn sm${kind === 'contract' ? ' primary' : ''}`} onClick={() => setKind('contract')}>{t('عقد إيجار (إيجار شهري)', 'Rental contract (monthly rent)')}</button></div>
      <label className="stack small">{kind === 'deal' ? t('الصفقة', 'Deal') : t('العقد', 'Contract')}<select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">{t('اختر…', 'Select…')}</option>{list.data?.map((x) => <option key={x.id} value={x.id}>{x.code}{x.data.price ? ` · ${app.money(Number(x.data.price))}` : ''}{x.data.monthlyRent ? ` · ${app.money(Number(x.data.monthlyRent))}` : ''}</option>)}</select></label>
      {kind === 'deal' && <div className="grid g3"><label className="stack small">{t('الدفعة المقدمة', 'Down payment')}<input type="number" min={0} step={amountStep(app.currency)} value={down} onChange={(e) => setDown(e.target.value)} /></label><label className="stack small">{t('عدد الأقساط', 'Number of instalments')}<input type="number" min={1} max={240} value={count} onChange={(e) => setCount(e.target.value)} /></label>
        <label className="stack small">{t('كل (شهر)', 'Every (months)')}<input type="number" min={1} max={12} value={every} onChange={(e) => setEvery(e.target.value)} /></label><label className="stack small">{t('أول استحقاق', 'First due date')}<input type="date" value={first} onChange={(e) => setFirst(e.target.value)} /></label></div>}
      <div><button className="btn primary" disabled={!target} onClick={go}>{t('إنشاء الجدول', 'Create schedule')}</button></div></section>
  );
}
