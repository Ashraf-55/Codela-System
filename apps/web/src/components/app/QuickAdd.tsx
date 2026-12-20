'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '../Providers';
import { useApp } from './AppShell';
import { newRecordHref } from '@/lib/new-record';

const GROUP_ORDER = ['customers', 'operations', 'catalog', 'inventory', 'finance', 'people', 'setup'];
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** Global "+ Add" menu (plan 4.3 quick actions). Shortcuts: Ctrl/⌘+K = search, Alt+N = this menu, "/" = search. */
export function QuickAdd() {
  const { locale } = useI18n(); const app = useApp(); const router = useRouter(); const ar = locale === 'ar'; const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null);
  const creatable = app.entities.filter((e) => e.canCreate && !e.noCreate).sort((a, b) => GROUP_ORDER.indexOf(a.group ?? 'setup') - GROUP_ORDER.indexOf(b.group ?? 'setup'));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); document.querySelector<HTMLInputElement>('.searchbox input')?.focus(); }
      else if (e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === '/' && !typing(e.target)) { e.preventDefault(); document.querySelector<HTMLInputElement>('.searchbox input')?.focus(); }
      else if (e.key === 'Escape') setOpen(false);
    };
    const onClick = (e: MouseEvent) => { if (open && box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey); window.addEventListener('mousedown', onClick); return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onClick); };
  }, [open]);
  if (!creatable.length) return null;
  return (
    <div ref={box} style={{ position: 'relative' }} data-tour="quickadd">
      <button className="btn sm primary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Alt+N">＋ {ar ? 'إضافة' : 'Add'}</button>
      {open && <div className="dropdown" role="menu" style={{ minWidth: 240, maxHeight: 360, overflow: 'auto', insetInlineEnd: 0 }}>
        {creatable.map((e) => <Link key={e.key} role="menuitem" href={newRecordHref(e.key)} onClick={() => { setOpen(false); router.prefetch(`/app/e/${e.key}`); }}><span>{app.label(e)}</span></Link>)}</div>}
    </div>
  );
}
