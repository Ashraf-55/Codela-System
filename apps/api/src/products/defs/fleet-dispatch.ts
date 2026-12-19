import { productSetting, tenantArabic, tenantLocalNow, type HookCtx, type ProductSetting, type RecordRow } from '../framework';
import { OR_SETTINGS, proximity } from './fleet-or';
import { flatMapSeq, mapSeq } from '../../async-seq';

/*
 * Smart dispatch (plan 7.8 / 8.3 "assignment with weighted scores"): every eligible driver gets a score out of 100 for a shipment
 * from four things the owner weighs in Settings — the driver's zone, how few tasks they hold, room left in their vehicle and
 * whether they are on shift — and the reason is written in words. The system only suggests: the dispatcher approves or changes
 * each one, and the reason of the driver actually chosen is stored on the assignment. A fifth weight, distance to the address, counts
 * only when both the driver's position and the address are known on the map (fleet-or.ts), so a missing location never lowers a score.
 */
const G = { groupAr: 'التوزيع الذكي للمناديب', groupEn: 'Smart dispatch' };
export const DISPATCH_SETTINGS: Record<string, ProductSetting> = {
  dispatchZoneWeight: { ...G, labelAr: 'أهمية منطقة المندوب', labelEn: 'Weight: driver zone', hintAr: 'المندوب اللي الشحنة في منطقته ياخد درجة أعلى', hintEn: 'A driver whose zone has the shipment scores higher', min: 0, max: 100, default: 40 },
  dispatchLoadWeight: { ...G, labelAr: 'أهمية قلة المهام', labelEn: 'Weight: fewer tasks', hintAr: 'المندوب اللي معاه مهام أقل ياخد درجة أعلى', hintEn: 'A driver holding fewer tasks scores higher', min: 0, max: 100, default: 30 },
  dispatchCapacityWeight: { ...G, labelAr: 'أهمية المساحة في المركبة', labelEn: 'Weight: vehicle room', hintAr: 'المركبة اللي فيها مساحة أكتر تاخد درجة أعلى', hintEn: 'More room left in the vehicle scores higher', min: 0, max: 100, default: 15 },
  dispatchShiftWeight: { ...G, labelAr: 'أهمية الوردية والميعاد', labelEn: 'Weight: shift & on time', hintAr: 'المندوب اللي في ورديته دلوقتي ياخد درجة أعلى', hintEn: 'A driver on shift now scores higher', min: 0, max: 100, default: 15 },
  dispatchMaxTasks: { ...G, labelAr: 'أقصى عدد مهام للمندوب في نفس الوقت', labelEn: 'Most open tasks per driver', min: 1, max: 200, default: 25 },
};

export const DISPATCHABLE = ['created', 'picked_up', 'at_hub', 'failed_attempt'];
const ACTIVE = ['assigned', 'accepted'];
const PRIORITY: Record<string, number> = { urgent: 0, high: 1, normal: 2 };

export interface Pool { tasks: Map<string, number>; grams: Map<string, number> }
/** Open tasks per driver and load per vehicle, from the active assignments. */
export async function currentPool(ctx: HookCtx): Promise<Pool> {
  const p: Pool = { tasks: new Map(), grams: new Map() };
  for (const st of ACTIVE) for (const a of await ctx.find('assignment', { status: st })) {
    const d = String(a.data.driverId); p.tasks.set(d, (p.tasks.get(d) ?? 0) + 1);
    if (a.data.vehicleId) { const v = String(a.data.vehicleId); p.grams.set(v, (p.grams.get(v) ?? 0) + Number((await ctx.get(String(a.data.shipmentId)))?.data.weightGrams ?? 0)); }
  }
  return p;
}

interface Env { w: { zone: number; load: number; cap: number; shift: number; near: number }; maxTasks: number; ar: boolean; minutes: number; today: string }
export async function dispatchEnv(ctx: HookCtx): Promise<Env> {
  const s = async (k: string) => await productSetting(ctx, DISPATCH_SETTINGS, k); const n = await tenantLocalNow(ctx);
  const ar = await tenantArabic(ctx);
  return { w: { zone: await s('dispatchZoneWeight'), load: await s('dispatchLoadWeight'), cap: await s('dispatchCapacityWeight'), shift: await s('dispatchShiftWeight'), near: await productSetting(ctx, OR_SETTINGS, 'dispatchProximityWeight') }, maxTasks: await s('dispatchMaxTasks'), ar, minutes: n.minutes, today: n.date };
}

export type Verdict = { ok: true; score: number; reason: string; vehicleId: string | null } | { ok: false; why: string };
const hm = (t: unknown) => (t ? Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5)) : null);

/** How well one driver fits one shipment (0-100) and why, or why they cannot take it. */
export async function evaluate(ctx: HookCtx, env: Env, s: RecordRow, d: RecordRow, pool: Pool): Promise<Verdict> {
  const L = (ar: string, en: string) => (env.ar ? ar : en);
  if (d.data.active === false) return { ok: false, why: L('غير نشط', 'inactive') };
  if (d.data.licenseExpiry && String(d.data.licenseExpiry) < env.today) return { ok: false, why: L('رخصته منتهية', 'licence expired') };
  const tasks = pool.tasks.get(d.id) ?? 0; if (tasks >= env.maxTasks) return { ok: false, why: L('بلغ أقصى عدد للمهام', 'at the task limit') };
  const w = Number(s.data.weightGrams); let cap = 0.5, vehicleId: string | null = null, capWhy = L('بدون مركبة', 'no vehicle');
  if (d.data.vehicleId) {
    const v = await ctx.get(String(d.data.vehicleId));
    if (v && v.data.status === 'active') {
      const total = Number(v.data.capacityKg) * 1000; const left = total - (pool.grams.get(v.id) ?? 0) - w;
      if (left < 0) return { ok: false, why: L('مركبته ممتلئة', 'vehicle full') };
      cap = left / total; vehicleId = v.id; capWhy = L(`مساحة المركبة ${Math.round(cap * 100)}٪`, `vehicle ${Math.round(cap * 100)}% free`);
    }
  }
  const zones = ((d.data.zones as { areaId?: string }[] | undefined) ?? []).map((z) => z.areaId);
  const zone = s.data.areaId && zones.includes(String(s.data.areaId)) ? 1 : d.data.branchId && d.data.branchId === s.data.destBranchId ? 0.6 : zones.length ? 0 : 0.3;
  const zoneWhy = zone === 1 ? L('في منطقته', 'in their zone') : zone === 0.6 ? L('من فرع التسليم', 'from the delivery branch') : zone === 0 ? L('خارج منطقته', 'outside their zone') : L('بدون مناطق محددة', 'no zones set');
  const start = hm(d.data.shiftStart), end = hm(d.data.shiftEnd); let shift = 1, shiftWhy = '';
  if (start !== null && end !== null) {
    const on = start <= end ? env.minutes >= start && env.minutes < end : env.minutes >= start || env.minutes < end; // a night shift crosses midnight
    if (on) { shift = 1; shiftWhy = L('في ورديته', 'on shift'); } else if (start > env.minutes) { shift = 0.6; shiftWhy = L(`ورديته تبدأ ${d.data.shiftStart}`, `shift starts ${d.data.shiftStart}`); }
    else { shift = s.data.expectedDate && String(s.data.expectedDate) <= env.today ? 0 : 0.2; shiftWhy = L('انتهت ورديته', 'shift over'); }
  }
  const near = await proximity(ctx, s, d); const nearW = near ? env.w.near : 0;
  const load = 1 - tasks / env.maxTasks; const sum = env.w.zone + env.w.load + env.w.cap + env.w.shift + nearW || 1;
  const score = Math.round(((env.w.zone * zone + env.w.load * load + env.w.cap * cap + env.w.shift * shift + nearW * (near?.score ?? 0)) / sum) * 100);
  const reason = [zoneWhy, near ? L(`على بُعد ${near.km} كم`, `${near.km} km away`) : '', L(`مهامه المفتوحة: ${tasks}`, `open tasks: ${tasks}`), capWhy, shiftWhy].filter(Boolean).join(' · ');
  return { ok: true, score, reason, vehicleId };
}

export interface Suggestion { code: string | null; areaId: string | null; priority: string; shipmentId: string; driverId: string; vehicleId: string | null; score: number; reason: string; others: { driverId: string; score: number }[] }
/**
 * Suggests a driver for every shipment waiting for one (most urgent first, at most `limit`), taking each pick into account for the next
 * (a driver's tasks and vehicle load grow as shipments are given to them). Shipments nobody can take come back with the reason.
 */
export async function suggest(ctx: HookCtx, limit = 200) {
  const env = await dispatchEnv(ctx); const pool = await currentPool(ctx); const drivers = await ctx.find('driver', { active: true });
  const waiting = (await flatMapSeq(DISPATCHABLE, async (st) => await ctx.find('shipment', { status: st }))).filter((s) => !s.data.driverId && !s.data.nextLineId)
    .sort((a, b) => (PRIORITY[String(a.data.priority)] ?? 2) - (PRIORITY[String(b.data.priority)] ?? 2) || String(a.data.expectedDate ?? '9').localeCompare(String(b.data.expectedDate ?? '9')) || a.createdAt.localeCompare(b.createdAt))
    .slice(0, limit);
  const items: Suggestion[] = []; const none: { code: string | null; shipmentId: string; why: string }[] = [];
  for (const s of waiting) {
    const ranked = (await mapSeq(drivers, async (d) => ({ d, v: await evaluate(ctx, env, s, d, pool) }))).filter((x): x is { d: RecordRow; v: Extract<Verdict, { ok: true }> } => x.v.ok).sort((a, b) => b.v.score - a.v.score);
    if (!ranked.length) { none.push({ code: s.code, shipmentId: s.id, why: env.ar ? 'مفيش مندوب متاح (خارج الوردية أو المركبات مليانة أو وصلوا لأقصى عدد مهام)' : 'No driver available (off shift, vehicles full or at the task limit)' }); continue; }
    const top = ranked[0]; items.push({ code: s.code, areaId: (s.data.areaId as string) ?? null, priority: String(s.data.priority ?? 'normal'), shipmentId: s.id, driverId: top.d.id, vehicleId: top.v.vehicleId, score: top.v.score, reason: top.v.reason, others: ranked.slice(1, 4).map((x) => ({ driverId: x.d.id, score: x.v.score })) });
    pool.tasks.set(top.d.id, (pool.tasks.get(top.d.id) ?? 0) + 1);
    if (top.v.vehicleId) pool.grams.set(top.v.vehicleId, (pool.grams.get(top.v.vehicleId) ?? 0) + Number(s.data.weightGrams));
  }
  return { items, none };
}
