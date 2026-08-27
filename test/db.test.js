import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openDb, encrypt, decrypt } from '../src/db.js';
test('synthetic seed has 3 managers and 5 households, and sensitive values are encrypted', () => {
  const db = openDb(join(mkdtempSync(join(tmpdir(), 'careos-test-')), 'seed.sqlite'));
  assert.equal(db.prepare("select count(*) n from users where role='operator'").get().n, 1);
  assert.equal(db.prepare('select count(*) n from managers').get().n, 3);
  assert.equal(db.prepare('select count(*) n from households').get().n, 5);
  const cipher = encrypt('서울특별시 합성 주소'); assert.notEqual(cipher, '서울특별시 합성 주소'); assert.equal(decrypt(cipher), '서울특별시 합성 주소');
});

test('database file is owner-only and incident resolution schema stores ciphertext', () => {
  const dir=mkdtempSync(join(tmpdir(),'careos-permission-')),file=join(dir,'private.sqlite'),db=openDb(file);
  assert.equal(statSync(file).mode & 0o077,0);const columns=db.prepare('PRAGMA table_info(incidents)').all().map(c=>c.name);assert.ok(columns.includes('resolution_cipher'));assert.ok(!columns.includes('resolution'));
  const marker='PRIVATE-RESOLUTION-MARKER';db.prepare('UPDATE incidents SET resolution_cipher=? WHERE id=?').run(encrypt(marker),'i-demo');assert.equal(readFileSync(file).includes(Buffer.from(marker)),false);
});

test('all sensitive store surfaces contain ciphertext and audit metadata contains no submitted marker',()=>{
  const dir=mkdtempSync(join(tmpdir(),'careos-privacy-matrix-')),file=join(dir,'privacy.sqlite'),db=openDb(file);const markers=['ADDR-PRIVATE-91','PREF-PRIVATE-92','EMERGENCY-PRIVATE-93','PHONE-PRIVATE-94','REQUEST-CONTACT-95','REQUEST-NOTES-96','APPLICATION-MOTIVE-97','APPLICATION-CONTACT-98','REPORT-NOTES-99','REPORT-FAMILY-100','SATISFACTION-101','INCIDENT-DESC-102','INCIDENT-INTERNAL-103','INCIDENT-FAMILY-104','INCIDENT-RESOLUTION-105','SESSION-RAW-106'];db.prepare('UPDATE households SET address_cipher=? WHERE id=?').run(encrypt(markers[0]),'hh-1');db.prepare('UPDATE care_recipients SET preferences_cipher=?,emergency_cipher=? WHERE id=?').run(encrypt(markers[1]),encrypt(markers[2]),'cr-1');db.prepare('UPDATE family_members SET phone_cipher=? WHERE id=?').run(encrypt(markers[3]),'family-1');db.prepare('INSERT INTO service_requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('privacy-request',null,'부모님','안심방문','서울','매주',encrypt(markers[4]),encrypt(markers[5]),'submitted','2026-08-20T00:00:00Z','2027-02-20T00:00:00Z',null);db.prepare('UPDATE manager_applications SET motivation_cipher=?,contact_cipher=? WHERE id=?').run(encrypt(markers[6]),encrypt(markers[7]),'ma-1');db.prepare('UPDATE visit_reports SET notes_cipher=?,family_message_cipher=? WHERE id=?').run(encrypt(markers[8]),encrypt(markers[9]),'r-3');db.prepare('UPDATE satisfaction_responses SET comment_cipher=? WHERE id=?').run(encrypt(markers[10]),'sat-3');db.prepare('UPDATE incidents SET description_cipher=?,internal_cipher=?,family_cipher=?,resolution_cipher=? WHERE id=?').run(encrypt(markers[11]),encrypt(markers[12]),encrypt(markers[13]),encrypt(markers[14]),'i-demo');db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(createHash('sha256').update(markers[15]).digest('hex'),'op-1','csrf-safe','2099-01-01T00:00:00Z');db.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?,?,?,?,?)').run('audit-privacy','op-1','operator','privacy_verified','database','privacy-matrix',null,null,'marker_free','2026-08-20T00:00:00Z');const raw=readFileSync(file);for(const marker of markers)assert.equal(raw.includes(Buffer.from(marker)),false,marker);const auditText=JSON.stringify(db.prepare('SELECT * FROM audit_events').all());for(const marker of markers)assert.equal(auditText.includes(marker),false,`audit:${marker}`);db.close();
});

test('production fails closed without an injected key or explicit bootstrap', () => {
  const moduleUrl=new URL('../src/db.js',import.meta.url).href,dir=mkdtempSync(join(tmpdir(),'careos-production-'));
  const missing=spawnSync(process.execPath,['--input-type=module','-e',`import {openDb} from ${JSON.stringify(moduleUrl)};openDb()`],{cwd:dir,env:{...process.env,NODE_ENV:'production',CAREOS_DB_PATH:join(dir,'missing.sqlite'),CAREOS_ENCRYPTION_KEY:''}});assert.notEqual(missing.status,0);
  const key=Buffer.alloc(32,7).toString('base64');const unbootstrapped=spawnSync(process.execPath,['--input-type=module','-e',`import {openDb} from ${JSON.stringify(moduleUrl)};openDb()`],{cwd:dir,env:{...process.env,NODE_ENV:'production',CAREOS_DB_PATH:join(dir,'empty.sqlite'),CAREOS_ENCRYPTION_KEY:key}});assert.notEqual(unbootstrapped.status,0);
  const devDir=mkdtempSync(join(tmpdir(),'careos-dev-promote-')),devFile=join(devDir,'dev.sqlite');const seeded=spawnSync(process.execPath,['--input-type=module','-e',`import {openDb} from ${JSON.stringify(moduleUrl)};openDb().close()`],{cwd:dir,env:{...process.env,NODE_ENV:'development',CAREOS_DATA_DIR:devDir,CAREOS_DB_PATH:devFile,CAREOS_ENCRYPTION_KEY:key}});assert.equal(seeded.status,0);const promoted=spawnSync(process.execPath,['--input-type=module','-e',`import {openDb} from ${JSON.stringify(moduleUrl)};openDb()`],{cwd:dir,env:{...process.env,NODE_ENV:'production',CAREOS_DATA_DIR:devDir,CAREOS_DB_PATH:devFile,CAREOS_ENCRYPTION_KEY:key}});assert.notEqual(promoted.status,0);assert.match(promoted.stderr.toString(),/production bootstrap marker/);
});

test('required entities, foreign keys and indexes exist',()=>{
  const db=openDb(join(mkdtempSync(join(tmpdir(),'careos-schema-')),'schema.sqlite'));
  const required=['users','households','care_recipients','family_members','managers','manager_trainings','consents','service_requests','visits','assignments','checklist_templates','checklist_responses','visit_reports','satisfaction_responses','incidents','audit_events','manager_applications','sessions'];
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
  for(const table of required)assert.ok(tables.has(table),`missing table ${table}`);
  assert.ok(db.prepare('PRAGMA foreign_key_list(visits)').all().some(fk=>fk.table==='households'));
  assert.ok(db.prepare('PRAGMA foreign_key_list(assignments)').all().some(fk=>fk.table==='visits'));
  assert.ok(db.prepare('PRAGMA foreign_key_list(visit_reports)').all().some(fk=>fk.table==='visits'));
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
  const indexes=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(i=>i.name));
  assert.ok(indexes.has('visits_status'));assert.ok(indexes.has('audit_target'));
});

test('CHECK and foreign key constraints reject invalid rows without changing state',()=>{
  const db=openDb(join(mkdtempSync(join(tmpdir(),'careos-constraints-')),'constraints.sqlite'));
  assert.throws(()=>db.prepare('UPDATE users SET role=? WHERE id=?').run('superadmin','op-1'));
  assert.throws(()=>db.prepare('UPDATE visits SET status=? WHERE id=?').run('not_a_status','v-1'));
  assert.throws(()=>db.prepare('INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('v-orphan','hh-does-not-exist','cr-1','안심방문',new Date().toISOString(),new Date().toISOString(),'requested',null,null,null,null,0,0,0,1));
  assert.equal(db.prepare('SELECT role FROM users WHERE id=?').get('op-1').role,'operator');
});

test('stale writes are rejected at the version-guarded update and identifiers/timestamps stay well-formed',()=>{
  const db=openDb(join(mkdtempSync(join(tmpdir(),'careos-version-')),'version.sqlite'));
  const before=db.prepare('SELECT version FROM households WHERE id=?').get('hh-1');
  assert.equal(before.version,1);
  const staleVersion=before.version;
  const firstWrite=db.prepare('UPDATE households SET coordinator=?,version=version+1 WHERE id=? AND version=?').run('새 코디네이터','hh-1',staleVersion);
  assert.equal(firstWrite.changes,1);
  const staleRetry=db.prepare('UPDATE households SET coordinator=?,version=version+1 WHERE id=? AND version=?').run('오래된 요청','hh-1',staleVersion);
  assert.equal(staleRetry.changes,0);
  const after=db.prepare('SELECT coordinator,version FROM households WHERE id=?').get('hh-1');
  assert.equal(after.coordinator,'새 코디네이터');assert.equal(after.version,2);
  for(const row of db.prepare('SELECT id FROM households UNION SELECT id FROM visits UNION SELECT id FROM managers UNION SELECT id FROM users').all())assert.match(row.id,/^[a-z]+-[a-z0-9-]+$/);
  for(const row of db.prepare('SELECT scheduled_start,scheduled_end FROM visits').all()){assert.ok(row.scheduled_start.endsWith('Z'));assert.equal(Number.isNaN(Date.parse(row.scheduled_start)),false);assert.ok(row.scheduled_end.endsWith('Z'));}
});

test('synthetic seed deterministically covers every visit, report and incident state',()=>{
  const db=openDb(join(mkdtempSync(join(tmpdir(),'careos-states-')),'states.sqlite'));
  const visitStatuses=new Set(db.prepare('SELECT DISTINCT status FROM visits').all().map(r=>r.status));
  for(const s of ['requested','confirmed','assigned','in_progress','report_submitted','completed','cancelled','incident_hold'])assert.ok(visitStatuses.has(s),`missing visit status ${s}`);
  const reportStatuses=new Set(db.prepare('SELECT DISTINCT status FROM visit_reports').all().map(r=>r.status));
  for(const s of ['draft','submitted','changes_requested','approved'])assert.ok(reportStatuses.has(s),`missing report status ${s}`);
  const incidentStatuses=new Set(db.prepare('SELECT DISTINCT status FROM incidents').all().map(r=>r.status));
  for(const s of ['open','resolved'])assert.ok(incidentStatuses.has(s),`missing incident status ${s}`);
  assert.ok(db.prepare('SELECT count(*) n FROM satisfaction_responses').get().n>=1);
});

test('resetting the synthetic seed twice reproduces identical entity ids and counts',()=>{
  const dbA=openDb(join(mkdtempSync(join(tmpdir(),'careos-reset-a-')),'seed.sqlite'));
  const dbB=openDb(join(mkdtempSync(join(tmpdir(),'careos-reset-b-')),'seed.sqlite'));
  const tables=['users','households','care_recipients','family_members','managers','manager_trainings','consents','visits','assignments','checklist_templates','checklist_responses','visit_reports','satisfaction_responses','incidents','manager_applications'];
  for(const table of tables){
    const idsA=dbA.prepare(`SELECT id FROM ${table} ORDER BY id`).all().map(r=>r.id);
    const idsB=dbB.prepare(`SELECT id FROM ${table} ORDER BY id`).all().map(r=>r.id);
    assert.deepEqual(idsA,idsB,`table ${table} ids differ across resets`);
  }
  const statusesA=dbA.prepare('SELECT id,status FROM visits ORDER BY id').all();
  const statusesB=dbB.prepare('SELECT id,status FROM visits ORDER BY id').all();
  assert.deepEqual(statusesA,statusesB);
});

test('one-time production bootstrap creates no demo identity and demo login is rejected',()=>{
  const serverUrl=new URL('../src/server.js',import.meta.url).href,dir=mkdtempSync(join(tmpdir(),'careos-production-bootstrap-')),key=Buffer.alloc(32,9).toString('base64');const script=`import {server,db} from ${JSON.stringify(serverUrl)};await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;const response=await fetch('http://127.0.0.1:'+port+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'operator@gyeotbom.demo',password:'demo-careos-2026'})});process.stdout.write(response.status+' '+db.prepare("SELECT value FROM database_meta WHERE key='environment'").get().value+' '+db.prepare("SELECT count(*) n FROM users WHERE email LIKE '%@gyeotbom.demo'").get().n);server.close();db.close()`;const result=spawnSync(process.execPath,['--input-type=module','-e',script],{cwd:dir,env:{...process.env,NODE_ENV:'production',CAREOS_DB_PATH:join(dir,'production.sqlite'),CAREOS_DATA_DIR:dir,CAREOS_ENCRYPTION_KEY:key,CAREOS_BOOTSTRAP_PRODUCTION:'1',CAREOS_BOOTSTRAP_OPERATOR_EMAIL:'operator@example.invalid',CAREOS_BOOTSTRAP_OPERATOR_PASSWORD:'a-strong-bootstrap-password'}});assert.equal(result.status,0,result.stderr.toString());assert.match(result.stdout.toString(),/401 production 0/);
});
