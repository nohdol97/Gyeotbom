import test from 'node:test';
import assert from 'node:assert/strict';
import { transitionVisit, transitionReport, safeCsv, costOf } from '../src/domain.js';

test('visit transition blocks direct completion from incident hold', () => {
  assert.throws(() => transitionVisit({ status: 'incident_hold', heldFromStatus: 'report_submitted' }, 'completed', { role: 'operator', resolved: true }), /안전 확인/);
});
test('assigned manager can start and submitted report can finish', () => {
  assert.equal(transitionVisit({ status: 'assigned' }, 'in_progress', { role: 'manager', assigned: true }).status, 'in_progress');
  assert.equal(transitionVisit({ status: 'in_progress' }, 'report_submitted', { role: 'manager', reportSubmitted: true }).status, 'report_submitted');
});
test('report state and CSV safety follow the domain contract', () => {
  assert.equal(transitionReport('submitted', 'changes_requested'), 'changes_requested');
  assert.equal(safeCsv('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(costOf({ actualMinutes: 90, travelMinutes: 20, directCost: 3000 }, { activityRate: 22000, travelRate: 10000 }), 39333);
});

test('visit and report state matrices accept only declared edges and keep rejected input unchanged',()=>{
  const statuses=['requested','confirmed','assigned','in_progress','report_submitted','completed','cancelled'];const allowed=new Set(['requested>confirmed','requested>cancelled','confirmed>assigned','confirmed>cancelled','assigned>in_progress','assigned>cancelled','in_progress>report_submitted','report_submitted>completed']);for(const from of statuses)for(const to of statuses){const key=`${from}>${to}`,visit={status:from};const context={role:to==='in_progress'||to==='report_submitted'?'manager':'operator',assigned:true,reportSubmitted:true};if(allowed.has(key))assert.equal(transitionVisit(visit,to,context).status,to,key);else {assert.throws(()=>transitionVisit(visit,to,context),undefined,key);assert.equal(visit.status,from)}}
  for(const from of ['confirmed','assigned','in_progress','report_submitted']){const held=transitionVisit({status:from},'incident_hold',{role:'manager'});assert.equal(held.heldFromStatus,from);assert.equal(transitionVisit(held,from,{role:'operator',resolved:true}).status,from);assert.throws(()=>transitionVisit(held,'completed',{role:'operator',resolved:true}))}
  assert.throws(()=>transitionVisit({status:'assigned'},'in_progress',{role:'operator',assigned:true}));assert.throws(()=>transitionVisit({status:'assigned'},'in_progress',{role:'manager',assigned:false}));assert.throws(()=>transitionVisit({status:'in_progress'},'report_submitted',{role:'manager',reportSubmitted:false}));assert.throws(()=>transitionVisit({status:'report_submitted'},'completed',{role:'operator',incidentOpen:true}));
  {const v={status:'assigned'};assert.throws(()=>transitionVisit(v,'in_progress',{role:'manager',assigned:false}));assert.equal(v.status,'assigned')}
  const reportEdges=new Set(['draft>submitted','submitted>changes_requested','submitted>approved','changes_requested>submitted']);for(const from of ['draft','submitted','changes_requested','approved'])for(const to of ['draft','submitted','changes_requested','approved'])reportEdges.has(`${from}>${to}`)?assert.equal(transitionReport(from,to),to):assert.throws(()=>transitionReport(from,to));
});
