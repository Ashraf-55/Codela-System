'use client';
import { useState } from 'react';
import { ApiError, api, toApiError } from '@/lib/api';
import { useApp, useAsync } from './AppShell';
import { useI18n } from '../Providers';

interface FileRow { id: string; name: string; mime: string; size: number; url: string; createdAt: string }
const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Files attached to one record. Access mirrors the record's own permissions on the server (read to list/download, update to add/remove). */
const MEDICAL = ['medicalRecord', 'medicalHistory', 'patient', 'toothRecord', 'dentalSession', 'dentalPlan', 'imagingRequest', 'labRequest'];
/** `ids` lists the files of several records together (every entry of one tooth); new files go to `id`. */
export function Attachments({ entity, id, ids, title }: { entity: string; id: string; ids?: string[]; title?: string }) {
  const app = useApp(); const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync(() => api<FileRow[]>(`/tenant/files?entityId=${encodeURIComponent((ids ?? [id]).join(','))}`), [id, (ids ?? []).join(',')]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(false);
  const purpose = MEDICAL.includes(entity) ? 'medical' : app.me.tenant.productSlug === 'learning' ? 'education' : 'document';
  const csrf = typeof document === 'undefined' ? '' : (document.cookie.split('; ').find((c) => c.startsWith('csrf='))?.split('=')[1] ?? '');
  async function upload(f: File) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/v1/tenant/files?purpose=${purpose}&entityType=${encodeURIComponent(entity)}&entityId=${encodeURIComponent(id)}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name), ...(csrf ? { 'x-csrf-token': csrf } : {}) }, body: f });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw toApiError(r.status, j, r.statusText);
      setMsg({ ok: true, text: t('تم رفع الملف.', 'File uploaded.') }); res.reload();
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); }
  }
  async function remove(fid: string) {
    setMsg(null); try { await api(`/tenant/files/${fid}`, { method: 'DELETE' }); res.reload(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); }
  }
  if (res.error?.status === 403) return null; // no permission to see this record's files
  return (
    <section className="card stack" aria-labelledby="att"><div className="row between"><h3 id="att">{title ?? t('المرفقات', 'Attachments')}</h3>
      <label className="btn sm">{busy ? t('جارٍ الرفع…', 'Uploading…') : t('رفع ملف', 'Upload file')}
        <input type="file" hidden disabled={busy} accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,.docx,.xlsx,.pptx,.txt,.csv" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} /></label></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {res.loading && !res.data && <div role="status" aria-busy="true">{t('جارٍ التحميل…', 'Loading…')}</div>}
      {res.data && res.data.data.length === 0 && <p className="muted small">{t('لا توجد مرفقات.', 'No attachments.')}</p>}
      {!!res.data?.data.some((f) => f.mime.startsWith('image/')) && <div className="thumb-grid">{res.data.data.filter((f) => f.mime.startsWith('image/')).map((f) => <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer" className="thumb-link" title={f.name}><img className="thumb" src={f.url} alt={f.name} loading="lazy" /><span className="small muted">{f.createdAt.slice(0, 10)}</span></a>)}</div>}
      {res.data?.data.map((f) => <div key={f.id} className="row between"><a href={f.url} target="_blank" rel="noopener noreferrer">{f.name}</a><span className="row"><span className="muted small">{fmtSize(f.size)}</span><button className="btn sm danger" onClick={() => remove(f.id)} aria-label={t('حذف', 'Delete')}>✕</button></span></div>)}
    </section>
  );
}
