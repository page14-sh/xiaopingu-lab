const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fixture } = require('../../../scripts/fixtures/v2-portal.cjs');
const { COLLECTIONS: C } = require('../assessment/model');

function monday(value) {
  const date = new Date(new Date(value).getTime() + 8 * 3600000);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function principal(role, subject) {
  return { role, subject, aud: 'xg-assessment', auth_method: role === 'visitor' ? 'intake-receipt' : 'counselor-edit', demo: false, exp: Date.now() + 60000 };
}

test('appointment claim is atomic and counselor confirmation opens the match', async () => {
  const f = await fixture();
  const id = randomUUID();
  const intake = await f.store.portal.createIntake({ id, view_token: id, client_claim_secret: 'xpg2_' + Buffer.alloc(32, 8).toString('base64url') });
  const visitor = principal('visitor', intake.visitor_user_id), counselor = principal('counselor', f.cid);
  const requested = await f.store.portal.patchIntake(intake, { match_request_cid: f.cid }, { role: 'visitor', principal: visitor });
  const start = new Date(Date.now() + 2 * 86400000); start.setUTCHours(2, 0, 0, 0);
  const end = new Date(start.getTime() + 50 * 60000);
  await f.store.portal.appointments.setAvailability(counselor, { week_start: monday(start), slots: [{ start_at: start.toISOString(), end_at: end.toISOString() }] });
  const appointment = await f.store.portal.appointments.request(visitor, { assessment_id: requested.id, counselor_id: f.cid, start_at: start.toISOString() });
  await assert.rejects(() => f.store.portal.appointments.request(visitor, { assessment_id: requested.id, counselor_id: f.cid, start_at: start.toISOString() }), { code: 'XPG_SLOT_TAKEN' });
  const confirmed = await f.store.portal.appointments.confirm(counselor, appointment.appointment_id);
  assert.equal(confirmed.status, 'confirmed');
  assert.ok((await f.source.get('assessments', requested.id)).match_id);
});

test('both parties must submit an equal amount before an appointment completes', async () => {
  const f = await fixture();
  const appointmentId = randomUUID(), start = new Date(Date.now() - 2 * 3600000), end = new Date(Date.now() - 3600000);
  const visitorId = (await f.source.get('assessments', f.asid)).visitor_user_id;
  await f.source.transaction((tx) => tx.put(C.appointments, appointmentId, { appointment_id: appointmentId, assessment_id: f.asid, visitor_id: visitorId, counselor_id: f.cid,
    start_at: start.toISOString(), end_at: end.toISOString(), status: 'confirmed', created_at: start.toISOString(), updated_at: start.toISOString() }));
  const visitorResult = await f.store.portal.appointments.feedback(principal('visitor', visitorId), appointmentId, { amount: 500, feedback: '有帮助' });
  assert.equal(visitorResult.status, 'feedback_pending');
  const counselorResult = await f.store.portal.appointments.feedback(principal('counselor', f.cid), appointmentId, { amount: 500, feedback: '已完成' });
  assert.equal(counselorResult.status, 'completed');
});

test('three overdue missing counselor feedback items block future matches', async () => {
  const f = await fixture();
  const visitorId = (await f.source.get('assessments', f.asid)).visitor_user_id;
  await f.source.transaction(async (tx) => {
    for (let i = 0; i < 3; i++) {
      const id = randomUUID(), end = new Date(Date.now() - (i + 1) * 3600000);
      await tx.put(C.appointments, id, { appointment_id: id, assessment_id: f.asid, visitor_id: visitorId, counselor_id: f.cid,
        start_at: new Date(end.getTime() - 50 * 60000).toISOString(), end_at: end.toISOString(), status: 'confirmed', created_at: end.toISOString(), updated_at: end.toISOString() });
    }
  });
  assert.equal(await f.store.portal.appointments.isCounselorBlocked(f.cid), true);
});

async function pending(f) {
  const id=randomUUID(), receipt='xpg2_'+require('node:crypto').randomBytes(32).toString('base64url');
  const intake=await f.store.portal.createIntake({id,view_token:id,client_claim_secret:receipt});
  const visitor=principal('visitor',intake.visitor_user_id);
  const record=await f.store.portal.patchIntake(intake,{match_request_cid:f.cid},{role:'visitor',principal:visitor});
  return { visitor, record, assessment_id:id, counselor_id:f.cid };
}

async function schedule() {
  const f=await fixture(), slots=[], start=new Date(Date.now()+2*86400000);
  start.setUTCHours(2,0,0,0);
  for(const minutes of [0,60])slots.push({
    start_at:new Date(+start+minutes*60000).toISOString(),
    end_at:new Date(+start+(minutes+50)*60000).toISOString()
  });
  const calendar={ week_start:monday(start), slots };
  const counselor=principal('counselor',f.cid), api=f.store.portal.appointments;
  await api.setAvailability(counselor,calendar);
  const book=(who,index=0)=>api.request(who.visitor,{assessment_id:who.assessment_id,counselor_id:f.cid,start_at:slots[index].start_at});
  return { f, counselor, api, calendar, book };
}

test('only one visitor can reserve a time, edits cannot release it and stale confirmations cannot claim a new booking',async()=>{
  const {f,counselor,api,calendar,book}=await schedule();
  const people=[await pending(f),await pending(f)];
  const results=await Promise.allSettled(people.map(who=>book(who)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const success=results.findIndex(r=>r.status==='fulfilled'), first=results[success].value;
  assert.equal(results[1-success].reason.code,'XPG_SLOT_TAKEN');
  await assert.rejects(book(people[success],1),{code:'XPG_SLOT_TAKEN'});
  await assert.rejects(api.setAvailability(counselor,{...calendar,slots:[]}),{code:'XPG_SLOT_TAKEN'});
  await api.setAvailability(counselor,calendar);
  const view=await api.availability(people[1-success].visitor,{...people[1-success],week_start:calendar.week_start});
  assert.equal(view.slots[0].state,'booked');
  assert.equal(view.slots[0].reservation,undefined);
  await assert.rejects(api.cancel(people[1-success].visitor,first.appointment_id),{code:'XG_FORBIDDEN'});
  await api.cancel(people[success].visitor,first.appointment_id);
  assert.equal((await f.source.get('assessments',first.assessment_id)).match_request_status,'pending');
  const second=await book(people[1-success]);
  assert.notEqual(second.appointment_id,first.appointment_id);
  await assert.rejects(api.confirm(counselor,first.appointment_id),{code:'XPG_APPOINTMENT_STATE'});
  assert.equal((await f.source.get('assessments',second.assessment_id)).match_id,null);
});

test('confirmation rolls back the approval, match and slot together, cancellation and rebooking retain one active cycle',async()=>{
  const {f,counselor,api,book}=await schedule(), who=await pending(f);
  const first=await book(who);
  await assert.rejects(api.confirm(principal('counselor',randomUUID()),first.appointment_id),{code:'XG_FORBIDDEN'});
  await assert.rejects(f.store.identity.approveRequest(counselor,who.record.current_request_id),{code:'XPG_CONFIRM_APPOINTMENT'});
  const before=f.source.snapshot();
  f.source.failNextWriteTo(C.appointments);
  await assert.rejects(api.confirm(counselor,first.appointment_id),/Injected/);
  assert.deepEqual(f.source.snapshot(),before);
  await api.confirm(counselor,first.appointment_id);
  const approved=await f.source.get('assessments',who.assessment_id);
  assert.ok(approved.match_id);
  await api.cancel(counselor,first.appointment_id);
  assert.equal((await f.source.get('assessments',who.assessment_id)).match_request_status,'approved');
  const next=await book(who,1);
  await api.confirm(counselor,next.appointment_id);
  assert.equal((await f.source.get(C.appointments,next.appointment_id)).match_id,approved.match_id);
  assert.equal(f.source.snapshot()[C.matches].size,before[C.matches].size+1);
});

test('rejecting a pending booking releases the slot and prevents another request on the rejected application',async()=>{
  const {f,counselor,api,book}=await schedule(), who=await pending(f);
  const booking=await book(who);
  await f.store.portal.patchIntake(who.record,{match_request_status:'rejected'},{role:'counselor',principal:counselor});
  assert.equal((await f.source.get(C.appointments,booking.appointment_id)).status,'cancelled');
  await assert.rejects(book(who),{code:'XG_FORBIDDEN'});
  assert.equal((await book(await pending(f))).status,'awaiting_counselor_confirmation');
});

test('overlapping and expired slots are not bookable, and expired unconfirmed requests do not require feedback',async()=>{
  const {f,api,counselor,calendar}=await schedule(), who=await pending(f);
  const [one,two]=calendar.slots;
  await assert.rejects(api.setAvailability(counselor,{...calendar,slots:[one,{...two,start_at:new Date(Date.parse(one.start_at)+600000).toISOString()}]}),{code:'XPG_SLOT_OVERLAP'});
  await assert.rejects(api.request(who.visitor,{...who,start_at:new Date(Date.now()-1000).toISOString()}),{code:'XPG_APPOINTMENT_EXPIRED'});
  assert.equal(require('./appointments').stateOf({...one,status:'awaiting_counselor_confirmation'},new Date(two.start_at)),'expired');
});
