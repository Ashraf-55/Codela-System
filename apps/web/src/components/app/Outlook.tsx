'use client';
import { Icon } from '@/components/site2/Icon';
import { api } from '@/lib/api';
import { useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

interface Data {
  currency: string; months: { month: string; income: number; spend: number; net: number }[];
  forecast: { income: number; spend: number; basedOnMonths: number } | null;
  anomalies: { kind: 'income' | 'spend'; month: string; value: number; average: number; changePct: number }[];
  restock: { name: string; inStock: number; daysLeft: number }[]; truncated: boolean;
}

/** Forecast, unusual months and items about to run out, with how they were worked out. Hidden from users without access. */
export function Outlook() {
  const { locale } = useI18n(); const app = useApp();
  if (!app.can('reports.read')) return null;
  return <Card ar={locale === 'ar'} money={app.money} />;
}
function Card({ ar, money }: { ar: boolean; money: (v: number) => string }) {
  const res = useAsync(() => api<Data>('/tenant/outlook'), []);
  const d = res.data?.data; if (!d) return null;
  const L = (a: string, e: string) => (ar ? a : e);
  const kind = (k: 'income' | 'spend') => (k === 'income' ? L('التحصيل', 'Income') : L('المصروفات', 'Spending'));
  return (
    <section className="card stack">
      <h2 style={{ margin: 0, fontSize: '1.2rem' }}>{L('التوقعات والتنبيهات', 'Forecast & alerts')}</h2>
      {d.forecast ? <p style={{ margin: 0 }}>{L('المتوقع للشهر الحالي: تحصيل ', 'Expected this month: income ')}<b>{money(d.forecast.income)}</b>{L('، ومصروفات ', ', spending ')}<b>{money(d.forecast.spend)}</b></p>
        : <p className="muted" style={{ margin: 0 }}>{L('التوقع محتاج 3 شهور كاملة من البيانات على الأقل.', 'A forecast needs at least 3 complete months of data.')}</p>}
      {d.anomalies.map((a) => <p key={a.kind} style={{ margin: 0 }}><Icon name="alert" size={16} /> {kind(a.kind)} {a.month}: {money(a.value)} ({a.changePct > 0 ? '+' : ''}{a.changePct}% {L('عن المتوسط', 'vs average')} {money(a.average)})</p>)}
      {d.restock.map((r) => <p key={r.name} style={{ margin: 0 }}><Icon name="box" size={16} /> {r.name}: {L(`يكفي حوالي ${r.daysLeft} يوم (الرصيد ${r.inStock})`, `about ${r.daysLeft} days left (${r.inStock} in stock)`)}</p>)}
      <p className="muted small" style={{ margin: 0 }}>{L(`محسوبة من المبالغ المسجلة كمقبوضة ومصروفة (مش الفواتير)، باتجاه خطي لآخر شهور كاملة، ومعدل السحب من المخزن في 90 يوم.${d.truncated ? ' البيانات كتيرة فاتحسب جزء منها.' : ''}`, `Based on money recorded as received and spent (not invoices), a linear trend over recent complete months, and 90 days of stock use.${d.truncated ? ' Large data: only part was counted.' : ''}`)}</p>
    </section>
  );
}
