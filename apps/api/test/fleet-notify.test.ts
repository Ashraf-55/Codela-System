import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { notificationOutbox, tenants } from '@codela/db';
import { setup, tenantClient, type TC } from './_helpers';
import { runQuery } from '@codela/db';

// Fleet gaps (plan 7.5): alerts leave the app (e-mail, SMS, WhatsApp) for the recipients the company chooses, and the people on each side of a shipment hear about it.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const fleet = () => tenantClient(ctx.app, 'alpha', 'fleet');
async function seed(f: TC) {
  const branch = (await f.create('branch', { name: 'Cairo Hub', address: '1 Ring Rd' })).body.data;
  const sender = (await f.create('customer', { name: 'Shop Sender', phone: '01001234567', email: 'shop@x.test' })).body.data;
  await f.create('shippingFeeRule', { name: 'Standard', serviceType: 'standard', baseFee: 5000, perKgFee: 1500, includedKg: 1, codFeeBp: 200 });
  const driver = (await f.create('driver', { name: 'Karim', phone: '01111111111', licenseNo: 'L-1', licenseExpiry: '2035-01-01', branchId: branch.id })).body.data;
  const van = (await f.create('fleetVehicle', { plate: 'del 123', type: 'van', capacityKg: 500 })).body.data;
  const r = await f.create('shipment', { senderId: sender.id, branchId: branch.id, recipientName: 'Mona', recipientPhone: '01099998888', recipientAddress: '5 Nile St', recipientCity: 'Giza', serviceType: 'standard', weightGrams: 2500, codAmount: 10000 }); const s = r.body.data;
  return { branch, sender, driver, van, s };
}
const outbox = async (tenantId: string) => (await ctx.db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, tenantId)));

describe('team alerts outside the app', () => {
  it('a recipient needs a valid address; each one gets only the events it chose, and an inactive one gets nothing', async () => {
    const f = await fleet(); const x = await seed(f);
    expect((await f.create('alertRecipient', { name: 'Ops', channel: 'email', address: 'not-an-email' })).status).toBe(400);
    expect((await f.create('alertRecipient', { name: 'Ops', channel: 'whatsapp', address: '12' })).status).toBe(400);
    const wa = (await f.create('alertRecipient', { name: 'Ops phone', channel: 'whatsapp', address: '٠١٠ ٢٢٢ ٣٣٣ ٤٤' })).body.data; expect(wa.data.address).toBe('01022233344');
    await f.create('alertRecipient', { name: 'Manager', channel: 'email', address: 'Boss@X.test', onIncident: false, onSettlement: true });
    await f.create('alertRecipient', { name: 'Old', channel: 'sms', address: '01055556666', active: false });
    expect((await f.create('incident', { shipmentId: x.s.id, type: 'damaged', description: 'Box crushed' })).status).toBe(201);
    const rows = (await outbox(f.tenantId)).filter((r) => r.template === 'team_alert');
    expect(rows.map((r) => [r.channel, r.toAddr])).toEqual([['whatsapp', '01022233344']]);
    expect(String((rows[0].payload as { title: string }).title)).toMatch(/حادثة جديدة/);
  });
});

describe('the people on each side of a shipment', () => {
  it('the recipient hears when it leaves for delivery, is delivered or fails; the merchant who sent it hears how it ended — one message each', async () => {
    const f = await fleet(); const x = await seed(f); const msgs = async () => (await outbox(f.tenantId)).filter((r) => r.template === 'status_update').map((r) => [r.channel, r.toAddr, (r.payload as { status: string }).status]);
    for (const st of ['picked_up', 'at_hub']) expect((await f.patch('shipment', x.s.id, { status: st })).status).toBe(200);
    expect((await msgs())).toEqual([]); // inside the network: nobody is messaged
    await f.create('assignment', { shipmentId: x.s.id, driverId: x.driver.id, vehicleId: x.van.id });
    expect((await f.patch('shipment', x.s.id, { status: 'out_for_delivery' })).status).toBe(200);
    expect((await msgs())).toEqual([['sms', '+201099998888', 'out_for_delivery']]);
    expect((await f.patch('shipment', x.s.id, { status: 'delivered' })).status).toBe(200);
    expect((await msgs()).slice(1)).toEqual([['sms', '+201099998888', 'delivered'], ['email', 'shop@x.test', 'delivered']]);
  });
  it('a company that turned off order messages sends none of them', async () => {
    const f = await fleet(); const x = await seed(f); (await runQuery(ctx.db.update(tenants).set({ notifyPrefs: { orders: false } }).where(eq(tenants.id, f.tenantId))));
    for (const st of ['picked_up', 'at_hub']) await f.patch('shipment', x.s.id, { status: st });
    await f.create('assignment', { shipmentId: x.s.id, driverId: x.driver.id, vehicleId: x.van.id }); await f.patch('shipment', x.s.id, { status: 'out_for_delivery' });
    expect((await outbox(f.tenantId)).filter((r) => r.template === 'status_update').map((r) => r.status)).toEqual(['opted_out']);
  });
});
