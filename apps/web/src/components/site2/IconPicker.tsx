'use client';
import { useRef } from 'react';
import { ICONS, ICON_GROUPS } from '@codela/design';
import { Icon } from './Icon';

/** Pick an icon from the internal library, with Arabic/English names and groups. Works with the keyboard and screen readers (each icon is a labelled button). */
export function IconPicker({ value, onChange, locale, label }: { value?: string; onChange: (key: string) => void; locale: 'ar' | 'en'; label: string }) {
  const ar = locale === 'ar'; const ref = useRef<HTMLDetailsElement>(null); const groups = Object.entries(ICON_GROUPS);
  return (
    <details ref={ref} className="icon-picker">
      <summary aria-label={`${label}: ${value ? (ar ? ICONS[value]?.ar : ICONS[value]?.en) : (ar ? 'بدون' : 'none')}`}><Icon name={value} size={22} /> <span className="small">{value ? (ar ? ICONS[value]?.ar : ICONS[value]?.en) : ar ? 'اختر أيقونة' : 'Choose an icon'}</span></summary>
      <div className="icon-pop">
        {groups.map(([g, names]) => { const keys = Object.entries(ICONS).filter(([, d]) => d.group === g); if (!keys.length) return null; return (
          <div key={g}><b className="small muted">{ar ? names.ar : names.en}</b>
            <div className="icon-grid">{keys.map(([k, d]) => <button key={k} type="button" className={`icon-btn${k === value ? ' on' : ''}`} aria-label={ar ? d.ar : d.en} aria-pressed={k === value} title={ar ? d.ar : d.en} onClick={() => { onChange(k); if (ref.current) ref.current.open = false; }}><Icon name={k} size={22} /></button>)}</div></div>); })}
      </div>
    </details>
  );
}
