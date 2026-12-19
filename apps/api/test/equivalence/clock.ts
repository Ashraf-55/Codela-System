/*
 * The equivalence snapshot pins the time of day (10:00 UTC, 12:00 Cairo) for the API and the demo seed: some answers depend on it
 * (a fleet driver "in shift" or not, the next line-haul departure). The date stays today's and the clock keeps running, so dates are
 * still compared as days from today. Loaded first by snapshot.ts and, with --import, by the seed it runs.
 */
const RealDate = Date;
const real = RealDate.now(); const d = new RealDate(real);
const offset = RealDate.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 10, 0, 0) - real;
class PinnedDate extends RealDate {
  constructor(...a: unknown[]) { if (a.length === 0) super(RealDate.now() + offset); else super(...(a as [string])); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = PinnedDate as DateConstructor;
export {};
