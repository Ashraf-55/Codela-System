import { and, eq } from 'drizzle-orm';
import { notificationTemplates, type Db, getOne } from '@codela/db';
/** A rendered message, ready for a provider. */
export interface Message { to: string; subject?: string; body: string }
import { ENUM_LABELS } from './products/labels';

type P = Record<string, unknown>;
const bi = (ar: string, en: string) => `${en}\n\n${ar}`;
/** Bilingual transactional templates. Payload keys are documented per template; missing keys render as empty text, never "undefined". */
export const TEMPLATES: Record<string, (p: P) => Message> = {
  team_alert: (p) => ({ to: '', subject: s(p.title), body: `${s(p.title)}${p.body ? `\n\n${s(p.body)}` : ''}` }), // the title is already bilingual
  table_ready: (p) => ({ to: '', subject: 'طاولتك جاهزة / Your table is ready', body: `${s(p.name)}، طاولتك جاهزة الآن، تفضّل إلى الاستقبال. (${s(p.code)})\n${s(p.name)}, your table is ready — please come to the host stand. (${s(p.code)})` }),
  campaign: (p) => ({ to: '', subject: 'عرض خاص / Special offer', body: `${s(p.name)}، ${s(p.message)}${p.coupon ? `\n\nكود الخصم / Coupon: ${s(p.coupon)}` : ''}` }), // a salon's own offer, in the words it wrote
  booking_created: (p) => ({ to: '', subject: `Booking ${p.code}`, body: `Hi ${p.name}, your booking ${p.code} on ${p.date} at ${p.time} was received. / تم استلام حجزك ${p.code} بتاريخ ${p.date} الساعة ${p.time}.` }),
  booking_slot_free: (p) => ({ to: '', subject: 'A place may be free / قد يتوفر موعد', body: bi(`مرحبًا ${s(p.name)}، قد يتوفر موعد بتاريخ ${s(p.date)} الساعة ${s(p.time)}. سارع بالحجز قبل أن يُشغل.`, `Hi ${s(p.name)}, a place may have opened up on ${s(p.date)} at ${s(p.time)}. Book soon before it is taken.`) }),
  appointment_confirmed: (p) => ({ to: '', subject: `Appointment confirmed ${p.code ?? ''} / تأكيد الموعد`, body: bi(`مرحبًا ${s(p.name)}، تم تأكيد موعدك ${s(p.code)} بتاريخ ${s(p.date)} الساعة ${s(p.time)}${p.provider ? ` مع ${s(p.provider)}` : ''}.`, `Hi ${s(p.name)}, your appointment ${s(p.code)} is confirmed for ${s(p.date)} at ${s(p.time)}${p.provider ? ` with ${s(p.provider)}` : ''}.`) }),
  appointment_reminder: (p) => ({ to: '', subject: 'Appointment reminder / تذكير بالموعد', body: bi(`تذكير: لديك موعد ${s(p.code)} غدًا/قريبًا بتاريخ ${s(p.date)} الساعة ${s(p.time)}.`, `Reminder: you have appointment ${s(p.code)} on ${s(p.date)} at ${s(p.time)}.`) }),
  class_reminder: (p) => ({ to: '', subject: 'Class reminder / تذكير بالحصة', body: bi(`تذكير: لدى ${s(p.child)} حصة بتاريخ ${s(p.date)} الساعة ${s(p.time)}.`, `Reminder: ${s(p.child)} has a class on ${s(p.date)} at ${s(p.time)}.`) }),
  absence_notice: (p) => ({ to: '', subject: 'Absence / غياب', body: bi(`لم يحضر ${s(p.child)} حصة بتاريخ ${s(p.date)}.`, `${s(p.child)} did not attend the class on ${s(p.date)}.`) }),
  fee_overdue: (p) => ({ to: '', subject: 'Fees reminder / تذكير بالرسوم', body: bi(`لدى ${s(p.child)} رسوم متأخرة. برجاء التواصل مع السنتر.`, `${s(p.child)} has overdue fees. Please contact the centre.`) }),
  order_update: (p) => ({ to: '', subject: `Order ${s(p.code)} / طلب`, body: bi(`تم تحديث حالة طلبك ${s(p.code)} إلى: ${s(p.status)}.`, `Your order ${s(p.code)} is now: ${s(p.status)}.`) }),
  subscription_notice: (p) => ({ to: '', subject: 'Subscription / الاشتراك', body: bi(`${s(p.messageAr)}`, `${s(p.messageEn)}`) }),
  payment_confirmation: (p) => ({ to: '', subject: `Payment received ${s(p.invoice)} / تم استلام الدفع`, body: bi(`تم استلام دفعتك للفاتورة ${s(p.invoice)} بمبلغ ${s(p.amount)} ${s(p.currency)}. شكرًا لك.`, `We received your payment for invoice ${s(p.invoice)}: ${s(p.amount)} ${s(p.currency)}. Thank you.`) }),
  // optional `title` names the record ("Ramadan ad (CN-0002)"); a status with a known label is shown in words in each language
  task_overdue: (p) => ({ to: '', subject: `مهمة متأخرة ${s(p.code)} / Overdue task ${s(p.code)}`, body: bi(`المهمة «${s(p.title)}» (${s(p.code)})${p.project ? ` في مشروع ${s(p.project)}` : ''} كان موعدها ${s(p.due)} ولم تنتهِ بعد.`, `The task "${s(p.title)}" (${s(p.code)})${p.project ? ` on ${s(p.project)}` : ''} was due on ${s(p.due)} and is not done yet.`) }),
  deadline_soon: (p) => ({ to: '', subject: `اقترب تسليم ${s(p.code)} / ${s(p.code)} is due soon`, body: bi(`موعد تسليم المشروع «${s(p.title)}» (${s(p.code)}) هو ${s(p.due)}.`, `The project "${s(p.title)}" (${s(p.code)}) is due on ${s(p.due)}.`) }),
  status_update: (p) => { const what = p.title ? `${s(p.title)} (${s(p.code)})` : s(p.code);
    return { to: '', subject: `${what} — ${st(p.status, 0)} / ${st(p.status, 1)}`, body: bi(`تم تحديث حالة ${what} إلى: ${st(p.status, 0)}.`, `Status of ${what} is now: ${st(p.status, 1)}.`) }; },
  verify_email: (p) => ({ to: '', subject: 'Verify your e-mail / تأكيد البريد', body: bi(`لتأكيد بريدك افتح الرابط (صالح 24 ساعة): ${s(p.link)}`, `Confirm your e-mail with this link (valid 24 hours): ${s(p.link)}`) }),
  password_reset: (p) => ({ to: '', subject: 'Reset your password / إعادة تعيين كلمة المرور', body: bi(`لإعادة تعيين كلمة المرور افتح الرابط (صالح ساعة واحدة): ${s(p.link)}\nإن لم تطلب ذلك فتجاهل الرسالة.`, `Reset your password with this link (valid 1 hour): ${s(p.link)}\nIgnore this message if you did not ask for it.`) }),
};
function s(v: unknown): string { return v === undefined || v === null ? '' : String(v); }
/** A status value in words (0 = Arabic, 1 = English) when it has a label, else as given. */
function st(v: unknown, i: 0 | 1): string { return ENUM_LABELS[s(v)]?.[i] ?? s(v); }

/** Variables each template may use in an owner/Super-Admin edited version, written {{name}}. Anything else is rejected at save time. */
export const TEMPLATE_VARS: Record<string, { vars: string[]; required?: string[] }> = {
  team_alert: { vars: ['title', 'body'] },
  table_ready: { vars: ['name', 'code'] },
  campaign: { vars: ['name', 'message', 'coupon'] },
  booking_created: { vars: ['name', 'code', 'date', 'time'] },
  booking_slot_free: { vars: ['name', 'date', 'time'] },
  appointment_confirmed: { vars: ['name', 'code', 'date', 'time', 'provider'] },
  appointment_reminder: { vars: ['code', 'date', 'time'] },
  class_reminder: { vars: ['child', 'date', 'time'] },
  absence_notice: { vars: ['child', 'date'] },
  fee_overdue: { vars: ['child'] },
  order_update: { vars: ['code', 'status'] },
  subscription_notice: { vars: ['messageEn', 'messageAr'] },
  payment_confirmation: { vars: ['invoice', 'amount', 'currency'] },
  status_update: { vars: ['code', 'status', 'title'] },
  task_overdue: { vars: ['code', 'title', 'due', 'project'] },
  deadline_soon: { vars: ['code', 'title', 'due'] },
  verify_email: { vars: ['link'], required: ['link'] },
  password_reset: { vars: ['link'], required: ['link'] },
};
export const TEMPLATE_SAMPLE: Record<string, string> = { name: 'Sara', code: 'BK-0042', date: '2027-01-15', time: '17:00', provider: 'Dr. Ahmed', status: 'ready', messageEn: 'Your add-on renews on 2027-02-01.', messageAr: 'تتجدد إضافتك في 2027-02-01.', invoice: 'INV-0007', amount: '149.00', currency: 'EGP', link: 'https://example.com/verify?token=sample', message: 'خصم 20% على كل الخدمات هذا الأسبوع.', coupon: 'WEEK20' };
const VAR = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
/** {{vars}} found in a text. */
export const varsIn = (t: string) => [...t.matchAll(VAR)].map((m) => m[1]);
/** Fills {{vars}}; unknown or missing variables render as empty text and control characters are removed (no header / log injection). */
const stripControl = (t: string) => Array.from(t).filter((ch) => { const c = ch.charCodeAt(0); return c === 9 || c === 10 || c === 13 || c >= 32; }).join('');
export const fillTemplate = (t: string, vars: Record<string, unknown>, allowed: string[]) => t.replace(VAR, (_m, k: string) => (allowed.includes(k) ? stripControl(s(vars[k])) : ''));

/** The message to send: the Super Admin's edited wording when one is active for this template + channel, else the built-in template. */
export async function renderTemplate(db: Db, key: string, channel: string, payload: P): Promise<Message | undefined> {
  const base = TEMPLATES[key]; if (!base) return undefined;
  const o = await getOne(db.select().from(notificationTemplates).where(and(eq(notificationTemplates.key, key), eq(notificationTemplates.channel, channel))));
  if (!o || !o.active) return base(payload);
  const allowed = TEMPLATE_VARS[key]?.vars ?? [];
  return { to: '', subject: [fillTemplate(o.subjectEn, payload, allowed), fillTemplate(o.subjectAr, payload, allowed)].filter(Boolean).join(' / '), body: `${fillTemplate(o.bodyEn, payload, allowed)}\n\n${fillTemplate(o.bodyAr, payload, allowed)}` };
}
