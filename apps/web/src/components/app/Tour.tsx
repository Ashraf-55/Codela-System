'use client';
import { useEffect, useState } from 'react';
import { useI18n } from '../Providers';
import { useApp } from './AppShell';

/** Four-step first-visit tour (plan 4.3). Shown once per user and browser; "Skip" or finishing both remember it. */
export function Tour() {
  const { locale } = useI18n(); const app = useApp(); const ar = locale === 'ar'; const key = `codela-tour-${app.me.user.id}`; const [i, setI] = useState<number | null>(null);
  const steps = [
    { sel: '.sidebar, .menu-btn', ar: 'من هنا تصل لكل أقسام النظام. الأقسام مجمّعة حسب طريقة العمل، وتظهر لك فقط الأقسام المسموح بها.', en: 'Everything is reached from here. Sections are grouped by how you work, and you only see what you are allowed to use.' },
    { sel: '.searchbox', ar: 'ابحث عن أي عميل أو سجل بالاسم أو الهاتف. اختصار: Ctrl+K أو زر /.', en: 'Find any customer or record by name or phone. Shortcut: Ctrl+K or /.' },
    { sel: '[data-tour="quickadd"]', ar: 'زر الإضافة السريعة لإنشاء أي سجل جديد. اختصار: Alt+N.', en: 'The quick-add button creates any new record. Shortcut: Alt+N.' },
    { sel: '[data-tour="lang"]', ar: 'غيّر اللغة بين العربية والإنجليزية في أي وقت، وسنتذكر اختيارك.', en: 'Switch between Arabic and English any time; your choice is remembered.' },
  ];
  useEffect(() => { try { if (!localStorage.getItem(key)) setI(0); } catch { /* storage blocked: no tour */ } }, [key]);
  // the highlighted element is the first VISIBLE match: on a phone the menu is a closed drawer, so step 1 points at its button
  useEffect(() => { if (i === null) return; const el = [...document.querySelectorAll(steps[i].sel)].find((e) => e.checkVisibility?.({ visibilityProperty: true }) ?? true); el?.classList.add('tour-target'); return () => el?.classList.remove('tour-target'); }, [i]); // eslint-disable-line react-hooks/exhaustive-deps
  if (i === null) return null;
  const done = () => { try { localStorage.setItem(key, '1'); } catch { /* ignore */ } setI(null); };
  const s = steps[i];
  return (
    <div className="tour" role="region" aria-live="polite" aria-label={ar ? 'جولة تعريفية' : 'Quick tour'}>
      <p style={{ margin: 0 }}>{ar ? s.ar : s.en}</p>
      <div className="row" style={{ marginTop: 10 }}><span className="muted small">{i + 1}/{steps.length}</span><span className="grow" />
        <button className="btn sm" onClick={done}>{ar ? 'تخطّي' : 'Skip'}</button>
        <button className="btn sm primary" onClick={() => (i + 1 < steps.length ? setI(i + 1) : done())}>{i + 1 < steps.length ? (ar ? 'التالي' : 'Next') : (ar ? 'ابدأ' : 'Start')}</button></div>
    </div>
  );
}
