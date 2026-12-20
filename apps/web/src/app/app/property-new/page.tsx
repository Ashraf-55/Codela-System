'use client';
import { amountStep, parseAmount } from '@codela/shared/src/money';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, uploadFile } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { Loading, useAsync, type Rec } from '@/components/app/AppShell';
import { LocationCascade } from '@/components/app/LocationCascade';
import { MapPickerField } from '@/components/app/MapPickerField';
import { MsgBox, useMed, useMsg } from '@/components/app/medical-ui';

const AMENITIES = ['elevator', 'parking', 'garden', 'security', 'pool', 'gym', 'balcony', 'central_ac', 'furnished', 'maid_room', 'storage', 'internet'];
const FINISH = ['core_shell', 'semi_finished', 'finished', 'super_lux'];

/** New property in four short steps: 1) kind, purpose, price, place  2) details  3) photos and video  4) review and publish. The rest sits under "more". */
export default function PropertyNew() {
  const { app, t } = useMed(); const router = useRouter(); const { msg, fail, clear } = useMsg(); const [step, setStep] = useState(1); const [busy, setBusy] = useState(false); const [up, setUp] = useState(false);
  const [f, setF] = useState({ purpose: 'sale', typeId: '', price: '', locationId: '', address: '', lat: '', lng: '', area: '', bedrooms: '', bathrooms: '', floor: '', finishing: '', amenities: [] as string[], images: [] as string[], videoUrl: '', title: '', featured: false, publish: true, description: '', brokerId: '', projectId: '' });
  const types = useAsync(() => api<Rec[]>('/tenant/p/propertyType?pageSize=100').then((r) => r.data), []);
  const locs = useAsync(() => api<Rec[]>('/tenant/p/location?pageSize=100').then((r) => r.data), []);
  const brokers = useAsync(() => (app.can('brokers.read') ? api<Rec[]>('/tenant/p/broker?pageSize=100&active=true').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  const projects = useAsync(() => (app.can('projects.read') ? api<Rec[]>('/tenant/p/project?pageSize=100').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  if (!app.can('properties.create')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية إضافة عقار.', 'You cannot add properties.')}</div>;
  if (!types.data || !locs.data) return <Loading />;
  const set = (k: keyof typeof f, v: unknown) => setF((s) => ({ ...s, [k]: v }));
  const typeName = types.data.find((x) => x.id === f.typeId)?.data.name; const locName = locs.data.find((x) => x.id === f.locationId)?.data.name;
  const autoTitle = [typeName, f.area ? `${f.area} m²` : '', locName].filter(Boolean).join(' ');
  const ok1 = !!f.typeId && !!f.locationId && Number(f.price) > 0 && (!!f.lat === !!f.lng);
  const lbl = (field: string, v: string) => enumLabel(v, app.locale, app.entity('property')?.fields[field] as never);

  async function photos(files: FileList | null) {
    if (!files?.length) return; setUp(true); clear();
    try { const urls: string[] = []; for (const file of Array.from(files).slice(0, 40 - f.images.length)) urls.push((await uploadFile('product', file)).url); set('images', [...f.images, ...urls]); } catch (e) { fail(e); } finally { setUp(false); }
  }
  async function save() {
    setBusy(true); clear();
    const num = (v: string) => (v === '' ? undefined : Number(v));
    const body: Record<string, unknown> = { purpose: f.purpose, typeId: f.typeId, locationId: f.locationId, price: parseAmount(f.price, app.currency), featured: f.featured, status: f.publish ? 'available' : 'inactive',
      ...(f.title.trim() ? { title: f.title.trim() } : {}), ...(f.address.trim() ? { address: f.address.trim() } : {}), ...(f.lat ? { lat: f.lat, lng: f.lng } : {}), ...(num(f.area) !== undefined ? { area: num(f.area) } : {}), ...(num(f.bedrooms) !== undefined ? { bedrooms: num(f.bedrooms) } : {}),
      ...(num(f.bathrooms) !== undefined ? { bathrooms: num(f.bathrooms) } : {}), ...(num(f.floor) !== undefined ? { floor: num(f.floor) } : {}), ...(f.finishing ? { finishing: f.finishing } : {}), ...(f.amenities.length ? { amenities: f.amenities.map((item) => ({ item })) } : {}),
      ...(f.images.length ? { images: f.images.map((url) => ({ url })) } : {}), ...(f.videoUrl.trim() ? { videoUrl: f.videoUrl.trim() } : {}), ...(f.description.trim() ? { description: f.description.trim() } : {}), ...(f.brokerId ? { brokerId: f.brokerId } : {}), ...(f.projectId ? { projectId: f.projectId } : {}) };
    try { const r = await api<Rec>('/tenant/p/property', { method: 'POST', body }); router.push(`/app/e/property/${r.data.id}`); } catch (e) { fail(e); } finally { setBusy(false); }
  }
  const steps = [t('النوع والسعر والمكان', 'Type, price, place'), t('التفاصيل', 'Details'), t('الصور والفيديو', 'Photos & video'), t('مراجعة ونشر', 'Review & publish')];
  const sel = (label: string, v: string, on: (x: string) => void, opts: { v: string; l: string }[], blank = '—') => <label className="stack small">{label}<select value={v} onChange={(e) => on(e.target.value)}><option value="">{blank}</option>{opts.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</select></label>;
  const nav = () => <div className="row between"><button className="btn" disabled={step === 1} onClick={() => setStep(step - 1)}>{t('رجوع', 'Back')}</button><div className="row"><button className="btn" disabled={!ok1 || busy} onClick={save}>{f.publish ? t('حفظ ونشر الآن', 'Save & publish now') : t('حفظ الآن', 'Save now')}</button><button className="btn primary" disabled={step === 1 && !ok1} onClick={() => setStep(step + 1)}>{t('التالي', 'Next')}</button></div></div>; // the details, photos and review are optional: the property can be saved as soon as its type, price and place are in

  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('عقار / وحدة جديدة', 'New property / unit')}</h1>
      <ol className="row" style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label={t('الخطوات', 'Steps')}>{steps.map((s, i) => <li key={s} className={`badge ${i + 1 === step ? 'info' : i + 1 < step ? 'ok' : ''}`} aria-current={i + 1 === step ? 'step' : undefined}>{i + 1}. {s}</li>)}</ol>
      <MsgBox msg={msg} />
      {step === 1 && <section className="card stack">
        <div className="row" role="group" aria-label={t('الغرض', 'Purpose')}>{['sale', 'rent'].map((p) => <button key={p} className={`btn${f.purpose === p ? ' primary' : ''}`} aria-pressed={f.purpose === p} onClick={() => set('purpose', p)}>{lbl('purpose', p)}</button>)}</div>
        <div className="grid g2">{sel(t('نوع العقار', 'Property type'), f.typeId, (x) => set('typeId', x), types.data.map((x) => ({ v: x.id, l: x.data.name })), t('اختر…', 'Select…'))}
          <label className="stack small">{f.purpose === 'rent' ? t('الإيجار الشهري', 'Monthly rent') : t('السعر', 'Price')}<input type="number" min={0} step={amountStep(app.currency)} value={f.price} onChange={(e) => set('price', e.target.value)} /></label>
          <div style={{ gridColumn: '1 / -1' }}><LocationCascade locs={locs.data} value={f.locationId} onChange={(x) => set('locationId', x)} locale={app.locale} govField={app.entity('location')?.fields.governorate} required /></div>
          <label className="stack small">{t('الشارع / العنوان التفصيلي', 'Street / detailed address')}<input value={f.address} onChange={(e) => set('address', e.target.value)} /></label></div>
        <div className="stack small"><span>{t('حدّد الموقع على الخريطة (اختياري)', 'Pick the location on the map (optional)')}</span><MapPickerField lat={f.lat} lng={f.lng} onPick={(la, ln) => setF((s) => ({ ...s, lat: la.toFixed(6), lng: ln.toFixed(6) }))} />
          <span className="muted">{t('رابط الخريطة يتولّد تلقائيًا من هذه النقطة.', 'The map link is built automatically from this point.')}</span></div>
        {nav()}</section>}
      {step === 2 && <section className="card stack">
        <div className="grid g3"><label className="stack small">{t('المساحة (م²)', 'Area (m²)')}<input type="number" min={0} value={f.area} onChange={(e) => set('area', e.target.value)} /></label>
          <label className="stack small">{t('الغرف', 'Bedrooms')}<input type="number" min={0} value={f.bedrooms} onChange={(e) => set('bedrooms', e.target.value)} /></label><label className="stack small">{t('الحمامات', 'Bathrooms')}<input type="number" min={0} value={f.bathrooms} onChange={(e) => set('bathrooms', e.target.value)} /></label>
          <label className="stack small">{t('الدور', 'Floor')}<input type="number" value={f.floor} onChange={(e) => set('floor', e.target.value)} /></label>
          {sel(t('التشطيب', 'Finishing'), f.finishing, (x) => set('finishing', x), FINISH.map((x) => ({ v: x, l: lbl('finishing', x) })))}</div>
        <fieldset className="stack small" style={{ border: 0, padding: 0, margin: 0 }}><legend>{t('المميزات', 'Amenities')}</legend><div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>{AMENITIES.map((a) => <label key={a} className="row small" style={{ gap: 4 }}><input type="checkbox" checked={f.amenities.includes(a)} onChange={(e) => set('amenities', e.target.checked ? [...f.amenities, a] : f.amenities.filter((x) => x !== a))} />{enumLabel(a, app.locale, app.entity('property')?.fields.amenities?.fields?.item as never)}</label>)}</div></fieldset>
        {nav()}</section>}
      {step === 3 && <section className="card stack">
        <label className="btn" style={{ alignSelf: 'start' }}>{up ? t('جارٍ الرفع…', 'Uploading…') : t('+ رفع صور', '+ Upload photos')}<input type="file" hidden multiple accept="image/png,image/jpeg,image/webp" disabled={up} onChange={(e) => { void photos(e.target.files); e.target.value = ''; }} /></label>
        {f.images.length ? <div className="row" style={{ flexWrap: 'wrap' }}>{f.images.map((u, i) => <figure key={u} style={{ margin: 0, position: 'relative' }}><img src={u} alt={`${t('صورة', 'Photo')} ${i + 1}`} style={{ width: 110, height: 80, objectFit: 'cover', borderRadius: 8 }} /><button className="btn sm" style={{ position: 'absolute', insetBlockStart: 2, insetInlineEnd: 2 }} aria-label={t('حذف الصورة', 'Remove photo')} onClick={() => set('images', f.images.filter((x) => x !== u))}>×</button></figure>)}</div> : <p className="muted small">{t('الصورة الأولى تظهر كصورة الإعلان.', 'The first photo is the advert picture.')}</p>}
        <label className="stack small">{t('رابط فيديو (اختياري)', 'Video link (optional)')}<input className="ltr" value={f.videoUrl} placeholder="https://" onChange={(e) => set('videoUrl', e.target.value)} /></label>
        {nav()}</section>}
      {step === 4 && <section className="card stack">
        <label className="stack small">{t('عنوان الإعلان', 'Advert title')}<input value={f.title} placeholder={autoTitle} onChange={(e) => set('title', e.target.value)} /><span className="muted">{t('لو تركته فارغًا يُكتب تلقائيًا: النوع + المساحة + المنطقة.', 'If left empty it is built automatically: type + area + place.')}</span></label>
        <dl className="stack small" style={{ margin: 0 }}>{([[t('الغرض', 'Purpose'), lbl('purpose', f.purpose)], [t('النوع', 'Type'), typeName], [t('المنطقة', 'Area'), locName], [t('السعر', 'Price'), app.money(parseAmount(f.price, app.currency))], [t('المساحة', 'Area (m²)'), f.area || '—'], [t('الصور', 'Photos'), String(f.images.length)]] as [string, string | undefined][]).map(([k, v]) => <div key={k} className="row between"><dt className="muted">{k}</dt><dd style={{ margin: 0 }}>{v}</dd></div>)}</dl>
        <label className="row"><input type="checkbox" checked={f.featured} onChange={(e) => set('featured', e.target.checked)} />{t('عقار مميّز (يظهر في المقدمة)', 'Featured (shown first)')}</label>
        <label className="row"><input type="checkbox" checked={f.publish} onChange={(e) => set('publish', e.target.checked)} />{t('نشر الآن على الموقع', 'Publish on the website now')}</label>
        <details><summary>{t('إضافي: الوصف والوسيط والمشروع', 'More: description, broker, project')}</summary><div className="stack" style={{ marginTop: 8 }}>
          <label className="stack small">{t('الوصف', 'Description')}<textarea rows={3} value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
          {!!brokers.data?.length && sel(t('الوسيط', 'Broker'), f.brokerId, (x) => set('brokerId', x), brokers.data.map((x) => ({ v: x.id, l: x.data.name })))}
          {!!projects.data?.length && sel(t('المشروع', 'Project'), f.projectId, (x) => set('projectId', x), projects.data.map((x) => ({ v: x.id, l: x.data.name })))}</div></details>
        <div className="row between"><button className="btn" onClick={() => setStep(3)}>{t('رجوع', 'Back')}</button><button className="btn primary" disabled={busy} onClick={save}>{f.publish ? t('حفظ ونشر', 'Save & publish') : t('حفظ كمسودة', 'Save as draft')}</button></div></section>}
    </>
  );
}
