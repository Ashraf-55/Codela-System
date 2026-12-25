'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect } from 'react';
import { useApp } from '@/components/app/AppShell';
import { dateFmt } from '@/lib/i18n';

export type RouteRow = { hubId?: string; lineId?: string; eta?: string; etaTime?: string };
// Fleet (plan 8.3): the route the network chose, as stops on a line — done stops ticked, the current hub lit, the delivery branch last.
export function RouteStrip({ rows, currentHubId, destBranchId, moving }: { rows: RouteRow[]; currentHubId?: string; destBranchId?: string; moving: boolean }) {
  const app = useApp(); const ar = app.locale === 'ar';
  useEffect(() => { app.ensureRefs(['branch', 'transportLine']); }, [app]);
  if (!rows.length) return <span className="muted">{ar ? 'بدون مسار بين المراكز (توصيل من نفس المركز أو يدوي)' : 'No hub route (same hub or handled by hand)'}</span>;
  const at = currentHubId ? rows.findIndex((r) => r.hubId === currentHubId) : -1;
  const when = (r: RouteRow) => (r.eta ? `${dateFmt(`${r.eta}T12:00:00`, app.locale)}${r.etaTime ? ` · ${r.etaTime}` : ''}` : '');
  return (
    <ol className="route" aria-label={ar ? 'مسار الشحنة' : 'Shipment route'}>
      {rows.map((r, i) => {
        const state = at < 0 ? 'todo' : i < at || (i === at && moving) ? 'done' : i === at ? 'now' : 'todo';
        return <li key={`${r.hubId}-${i}`} className={`route-stop ${state}`}>
          <span className="route-dot" aria-hidden>{state === 'done' ? '✓' : state === 'now' ? '●' : i + 1}</span>
          <span><b>{app.refTitle('branch', r.hubId)}</b><small className="muted">{when(r)}</small></span>
          {r.lineId && <span className={`route-leg${state === 'done' && i === at ? ' live' : ''}`}><Icon name="truck" size={16} /> {app.refTitle('transportLine', r.lineId).split(' ').pop()}</span>}
        </li>;
      })}
      {destBranchId && <li className="route-stop todo"><span className="route-dot" aria-hidden><Icon name="flag" size={16} /></span><span><b>{app.refTitle('branch', destBranchId)}</b><small className="muted">{ar ? 'فرع التسليم' : 'Delivery branch'}</small></span></li>}
    </ol>
  );
}
