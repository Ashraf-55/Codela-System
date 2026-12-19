import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { tenantClient, type TC } from './_helpers';

// Learn gaps (plan 7.4): the attendance of centre classes counts toward the course the group studies, alongside its live sessions,
// and the guardian and teacher portal screens get what they show (course attendance, each class's list and marks).
const PW = 'Str0ng-Pass!1';
function build() { const db = createDb(':memory:'); seedPlatform(db); return createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test', portalEmailVerification: false }); }
const host = (slug: string) => `${slug}.codela.test`;
async function portal(app: Awaited<ReturnType<typeof build>>, email: string, name: string) {
  const agent = request.agent(app); const r = await agent.post('/api/v1/public/portal/register').set('Host', host('alpha')).send({ name, email, password: PW }); expect(r.status).toBe(201);
  const csrf = r.body.data.csrfToken as string; const u = (p: string) => `/api/v1/public/portal/learning${p}`;
  return { get: (p: string) => agent.get(u(p)).set('Host', host('alpha')), post: (p: string, b: object = {}) => agent.post(u(p)).set('Host', host('alpha')).set('x-csrf-token', csrf).send(b) };
}
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function seed(c: TC) {
  const cat = (await c.create('category', { name: 'Secondary' })).body.data; const mona = (await c.create('instructor', { name: 'Mona', email: 'mona@x.test' })).body.data;
  const course = (await c.create('course', { title: 'Math', categoryId: cat.id, instructorId: mona.id, price: 0, level: 'beginner' })).body.data; await c.create('lesson', { courseId: course.id, title: 'L1', position: 1 }); await c.patch('course', course.id, { status: 'published' });
  const other = (await c.create('course', { title: 'Physics', categoryId: cat.id, instructorId: mona.id, price: 0, level: 'beginner' })).body.data; await c.create('lesson', { courseId: other.id, title: 'P1', position: 1 }); await c.patch('course', other.id, { status: 'published' });
  const ali = (await c.create('student', { name: 'Ali', email: 'ali@x.test' })).body.data; const enr = (await c.create('enrollment', { studentId: ali.id, courseId: course.id })).body.data;
  const enr2 = (await c.create('enrollment', { studentId: ali.id, courseId: other.id })).body.data;
  const g = (await c.create('studentGroup', { name: 'Group A', courseId: course.id, instructorId: mona.id })).body.data; await c.create('groupMember', { groupId: g.id, studentId: ali.id });
  const free = (await c.create('studentGroup', { name: 'Physics B', courseId: other.id, instructorId: mona.id })).body.data; await c.create('groupMember', { groupId: free.id, studentId: ali.id });
  return { mona, course, other, ali, enr, enr2, g, free };
}
type X = Awaited<ReturnType<typeof seed>>;
const klass = async (c: TC, x: X, date: string, groupId = x.g.id, startTime = '10:00') => (await c.create('classSession', { kind: 'group', groupId, instructorId: x.mona.id, date, startTime, durationMin: 60 })).body.data;
const enrollment = async (c: TC, id: string) => (await c.get('enrollment', id)).body.data.data;

describe('class attendance counts toward the course', () => {
  it('a class of a group that studies a course is tied to the student\'s enrolment, and the course attendance rate follows every mark', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c);
    const k1 = await klass(c, x, daysAgo(14)), k2 = await klass(c, x, daysAgo(7)), k3 = await klass(c, x, daysAgo(1));
    const a1 = (await c.create('classAttendance', { classSessionId: k1.id, studentId: x.ali.id, status: 'present' })).body.data; expect(a1.data.enrollmentId).toBe(x.enr.id);
    await c.create('classAttendance', { classSessionId: k2.id, studentId: x.ali.id, status: 'absent' });
    expect(await enrollment(c, x.enr.id)).toMatchObject({ attendedCount: 1, missedCount: 1, attendancePct: 50 });
    const a3 = (await c.create('classAttendance', { classSessionId: k3.id, studentId: x.ali.id, status: 'excused' })).body.data; // excused counts as neither
    expect(await enrollment(c, x.enr.id)).toMatchObject({ attendedCount: 1, missedCount: 1, attendancePct: 50 });
    await c.patch('classAttendance', a3.id, { status: 'late' }); expect(await enrollment(c, x.enr.id)).toMatchObject({ attendedCount: 2, missedCount: 1, attendancePct: 67 });
    expect((await c.del('classAttendance', a1.id)).status).toBe(200); expect(await enrollment(c, x.enr.id)).toMatchObject({ attendedCount: 1, missedCount: 1, attendancePct: 50 });
    expect((await enrollment(c, x.enr2.id)).attendancePct ?? null).toBeNull(); // the other course is untouched
  });
  it('each class counts for the course of its own group only; live sessions of the course count too', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c);
    const k = await klass(c, x, daysAgo(3), x.free.id); const a = (await c.create('classAttendance', { classSessionId: k.id, studentId: x.ali.id, status: 'present' })).body.data; expect(a.data.enrollmentId).toBe(x.enr2.id);
    expect(await enrollment(c, x.enr2.id)).toMatchObject({ attendedCount: 1, attendancePct: 100 });
    const live = (await c.create('liveSession', { courseId: x.course.id, title: 'Live 1', startsAt: `${daysAgo(2)}T18:00:00.000Z`, durationMin: 60 })).body.data;
    expect((await c.create('attendance', { sessionId: live.id, enrollmentId: x.enr.id, status: 'absent' })).status).toBe(201);
    const k2 = await klass(c, x, daysAgo(1)); await c.create('classAttendance', { classSessionId: k2.id, studentId: x.ali.id, status: 'present' });
    expect(await enrollment(c, x.enr.id)).toMatchObject({ attendedCount: 1, missedCount: 1, attendancePct: 50 });
  });
});

describe('portal screens', () => {
  it('the teacher sees each class with its students and marks, can correct a mark, and the course rate follows', async () => {
    const app = build(); const c = await tenantClient(app, 'alpha', 'learning'); const x = await seed(c); const k = await klass(c, x, today, x.g.id, '08:00');
    const t = await portal(app, 'mona@x.test', 'Mona'); const row = (await t.get(`/teacher/schedule?from=${today}&to=${today}`)).body.data[0];
    expect(row).toMatchObject({ id: k.id, students: [{ id: x.ali.id, name: 'Ali' }], attendance: {} });
    expect((await t.post(`/teacher/classes/${k.id}/attendance`, { studentId: x.ali.id, status: 'absent' })).status).toBe(201);
    expect((await t.post(`/teacher/classes/${k.id}/attendance`, { studentId: x.ali.id, status: 'present' })).status).toBe(200);
    expect((await t.get(`/teacher/schedule?from=${today}&to=${today}`)).body.data[0].attendance).toEqual({ [x.ali.id]: 'present' });
    expect(await enrollment(c, x.enr.id)).toMatchObject({ attendedCount: 1, missedCount: 0, attendancePct: 100 });
    expect((await t.post(`/teacher/classes/${k.id}/held`)).status).toBe(200);
  });
  it('the guardian sees each course with its progress and attendance rate, after consent only', async () => {
    const app = build(); const c = await tenantClient(app, 'alpha', 'learning'); const x = await seed(c);
    const g = (await c.create('guardian', { name: 'Hoda', phone: '01001234567', email: 'hoda@x.test' })).body.data; await c.create('guardianLink', { guardianId: g.id, studentId: x.ali.id, primary: true });
    const k = await klass(c, x, daysAgo(2)); await c.create('classAttendance', { classSessionId: k.id, studentId: x.ali.id, status: 'present' });
    const h = await portal(app, 'hoda@x.test', 'Hoda'); expect((await h.get(`/guardian/children/${x.ali.id}`)).status).toBe(403);
    expect((await h.post(`/guardian/children/${x.ali.id}/consent`, { consent: true })).status).toBe(200);
    const v = (await h.get(`/guardian/children/${x.ali.id}`)).body.data; expect(v.courses).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Math', attendancePct: 100, attended: 1, missed: 0 })]));
    expect(v.attendance[0]).toMatchObject({ status: 'present' });
  });
});
