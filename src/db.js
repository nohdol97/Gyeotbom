import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv, scryptSync } from 'node:crypto';
import { join } from 'node:path';

const dataDir = process.env.CAREOS_DATA_DIR || join(process.cwd(), '.data');
const keyPath = join(dataDir, 'development-key');
export function key() { mkdirSync(dataDir, { recursive: true, mode: 0o700 }); if (process.env.CAREOS_ENCRYPTION_KEY) { const injected = Buffer.from(process.env.CAREOS_ENCRYPTION_KEY, 'base64'); if (injected.length !== 32) throw new Error('CAREOS_ENCRYPTION_KEY must decode to 32 bytes'); return injected; } if (process.env.NODE_ENV === 'production') throw new Error('CAREOS_ENCRYPTION_KEY is required in production'); if (!existsSync(keyPath)) writeFileSync(keyPath, randomBytes(32).toString('base64'), { mode: 0o600 }); return Buffer.from(readFileSync(keyPath, 'utf8'), 'base64'); }
export function encrypt(value) { if (value == null || value === '') return null; const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key(), iv); const result = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]); return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${result.toString('base64')}`; }
export function decrypt(value) { if (!value) return ''; const [iv, tag, text] = value.split('.').map((part) => Buffer.from(part, 'base64')); const decipher = createDecipheriv('aes-256-gcm', key(), iv); decipher.setAuthTag(tag); return Buffer.concat([decipher.update(text), decipher.final()]).toString('utf8'); }
export function passwordHash(password, salt = randomBytes(16).toString('base64')) { return `${salt}.${scryptSync(password, salt, 64).toString('base64')}`; }
export function verifyPassword(password, stored) { const [salt] = stored.split('.'); return passwordHash(password, salt) === stored; }
export function defaultDbPath() { return process.env.CAREOS_DB_PATH || join(dataDir, 'careos-v0-1-seeded.sqlite'); }
// 운영 판정은 NODE_ENV 하나에 걸지 않는다. 데이터베이스가 스스로 선언한 environment 표식을 함께 읽어,
// NODE_ENV 가 비어 있어도(=미설정) 운영 DB 를 데모로 오인하지 않게 한다.
export function declaredEnvironment(file) {
	  if (!existsSync(file)) return '';
	  let db = null;
	  try { db = /** @type {any} */ (new DatabaseSync(file, { readOnly: true })); return db.prepare("SELECT value FROM database_meta WHERE key='environment'").get()?.value || ''; }
	  catch { return ''; }
	  finally { try { db?.close(); } catch {} }
}
export function isProductionDb(file) { return process.env.NODE_ENV === 'production' || declaredEnvironment(file) === 'production'; }
export function openDb(file = defaultDbPath()) {
	  const production = isProductionDb(file);
	  if (production && !process.env.CAREOS_ENCRYPTION_KEY) throw new Error('CAREOS_ENCRYPTION_KEY is required for a production database');
	  mkdirSync(dataDir, { recursive: true, mode: 0o700 }); key(); const db = /** @type {any} */ (new DatabaseSync(file)); try { chmodSync(file, 0o600); chmodSync(dataDir, 0o700); } catch {} db.exec('PRAGMA foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('family','manager','operator')), email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, login_enabled INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE IF NOT EXISTS database_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS households(id TEXT PRIMARY KEY, label TEXT NOT NULL, address_cipher TEXT, coordinator TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE IF NOT EXISTS care_recipients(id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id), name TEXT NOT NULL, preferences_cipher TEXT, emergency_cipher TEXT, active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE IF NOT EXISTS family_members(id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES users(id), household_id TEXT NOT NULL REFERENCES households(id), relation TEXT NOT NULL, phone_cipher TEXT, version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE IF NOT EXISTS managers(id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES users(id), region TEXT NOT NULL, availability TEXT NOT NULL, experience_cipher TEXT, active INTEGER NOT NULL, activity_rate INTEGER NOT NULL, travel_rate INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS manager_trainings(id TEXT PRIMARY KEY, manager_id TEXT NOT NULL REFERENCES managers(id), training TEXT NOT NULL, completed_at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS consents(id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id), type TEXT NOT NULL, document_version TEXT NOT NULL, method TEXT NOT NULL, consented_at TEXT, withdrawn_at TEXT, verified_by TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
	CREATE TABLE IF NOT EXISTS service_requests(id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id), target TEXT, help TEXT, region TEXT, schedule TEXT, contact_cipher TEXT, notes_cipher TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, retention_until TEXT NOT NULL, converted_visit_id TEXT REFERENCES visits(id));
CREATE TABLE IF NOT EXISTS manager_applications(id TEXT PRIMARY KEY, region TEXT NOT NULL, availability TEXT NOT NULL, experience_cipher TEXT, motivation_cipher TEXT, contact_cipher TEXT, status TEXT NOT NULL, retention_until TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS visits(id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id), recipient_id TEXT NOT NULL REFERENCES care_recipients(id), service TEXT NOT NULL, scheduled_start TEXT NOT NULL, scheduled_end TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('requested','confirmed','assigned','in_progress','report_submitted','completed','cancelled','incident_hold')), held_from_status TEXT, family_request_cipher TEXT, actual_start TEXT, actual_end TEXT, actual_minutes INTEGER NOT NULL DEFAULT 0, travel_minutes INTEGER NOT NULL DEFAULT 0, direct_cost INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS assignments(id TEXT PRIMARY KEY, visit_id TEXT UNIQUE NOT NULL REFERENCES visits(id), manager_id TEXT NOT NULL REFERENCES managers(id), activity_rate INTEGER NOT NULL, travel_rate INTEGER NOT NULL, assigned_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS checklist_templates(id TEXT PRIMARY KEY, service TEXT NOT NULL, label TEXT NOT NULL, sort_order INTEGER NOT NULL, prohibited INTEGER NOT NULL DEFAULT 0);
	CREATE TABLE IF NOT EXISTS checklist_responses(id TEXT PRIMARY KEY, visit_id TEXT NOT NULL REFERENCES visits(id), template_id TEXT NOT NULL REFERENCES checklist_templates(id), checked INTEGER NOT NULL, saved_at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS visit_attention(visit_id TEXT PRIMARY KEY REFERENCES visits(id), acknowledged_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS visit_reports(id TEXT PRIMARY KEY, visit_id TEXT UNIQUE NOT NULL REFERENCES visits(id), status TEXT NOT NULL CHECK(status IN ('draft','submitted','changes_requested','approved')), notes_cipher TEXT, family_message_cipher TEXT, follow_up INTEGER NOT NULL DEFAULT 0, submitted_at TEXT, approved_at TEXT, published_at TEXT, reviewer_id TEXT REFERENCES users(id), change_reason TEXT);
CREATE TABLE IF NOT EXISTS satisfaction_responses(id TEXT PRIMARY KEY, report_id TEXT NOT NULL REFERENCES visit_reports(id), family_user_id TEXT NOT NULL REFERENCES users(id), score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5), intent TEXT NOT NULL, comment_cipher TEXT, UNIQUE(report_id, family_user_id));
CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, visit_id TEXT NOT NULL REFERENCES visits(id), priority TEXT NOT NULL CHECK(priority IN ('high','medium','low')), status TEXT NOT NULL CHECK(status IN ('open','resolved')), type TEXT NOT NULL, description_cipher TEXT, internal_cipher TEXT, family_cipher TEXT, reporter_id TEXT NOT NULL REFERENCES users(id), resolved_at TEXT, resolution_cipher TEXT);
CREATE TABLE IF NOT EXISTS audit_events(id TEXT PRIMARY KEY, actor_user_id TEXT, actor_role TEXT NOT NULL, action TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, before_status TEXT, after_status TEXT, reason_code TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), csrf_token TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS visits_status ON visits(status); CREATE INDEX IF NOT EXISTS audit_target ON audit_events(target_type,target_id);`);
	  migratePrivacySchema(db);
	  if (production) {
	    if (process.env.CAREOS_ALLOW_DEMO_SEED === '1') throw new Error('Demo seed is forbidden in production');
	    const environment=db.prepare("SELECT value FROM database_meta WHERE key='environment'").get()?.value;
	    const demo=db.prepare("SELECT value FROM database_meta WHERE key='demo_seed'").get()?.value;
	    if (process.env.CAREOS_BOOTSTRAP_PRODUCTION === '1') {
	      if (environment || db.prepare('SELECT count(*) n FROM users').get().n) throw new Error('Production bootstrap requires a new empty database');
	      const email=process.env.CAREOS_BOOTSTRAP_OPERATOR_EMAIL,password=process.env.CAREOS_BOOTSTRAP_OPERATOR_PASSWORD;
	      if (!email || !password || password.length<12 || email.endsWith('@gyeotbom.demo')) throw new Error('Non-demo operator email and a 12+ character password are required');
	      put(db,'INSERT INTO users VALUES(?,?,?,?,?,?,?)',['production-operator','operator',email,'초기 운영자',passwordHash(password),new Date().toISOString(),1]);
	      put(db,'INSERT INTO database_meta VALUES(?,?,?)',['environment','production',new Date().toISOString()]);
	      put(db,'INSERT INTO database_meta VALUES(?,?,?)',['demo_seed','0',new Date().toISOString()]);
	    } else if (environment!=='production' || demo==='1' || db.prepare("SELECT 1 FROM users WHERE email LIKE '%@gyeotbom.demo' LIMIT 1").get()) throw new Error('Production database must carry a non-demo production bootstrap marker');
	  } else seed(db); return db;
}
const seedBase = Date.parse('2026-08-20T09:00:00.000Z'); const now = () => new Date(seedBase).toISOString(); const days = (n) => new Date(seedBase + n * 86400000).toISOString();
function put(db, sql, values) { db.prepare(sql).run(...values); }
function columnNames(db,table){return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column)=>column.name));}
function migratePrivacySchema(db){
  const userColumns=columnNames(db,'users');if(!userColumns.has('login_enabled'))db.exec('ALTER TABLE users ADD COLUMN login_enabled INTEGER NOT NULL DEFAULT 1');
  for(const table of ['managers','manager_applications']){const columns=columnNames(db,table);if(columns.has('experience')&&!columns.has('experience_cipher'))db.exec(`ALTER TABLE ${table} ADD COLUMN experience_cipher TEXT`);if(columns.has('experience')){for(const row of db.prepare(`SELECT id,experience FROM ${table} WHERE experience IS NOT NULL AND experience<>''`).all())db.prepare(`UPDATE ${table} SET experience_cipher=?,experience='' WHERE id=?`).run(encrypt(row.experience),row.id);}}
}
function seed(db) {
	  if (db.prepare('SELECT count(*) as n FROM users').get().n) return;
	  put(db,'INSERT OR REPLACE INTO database_meta VALUES(?,?,?)',['environment','development','2026-08-20T00:00:00.000Z']);
	  put(db,'INSERT OR REPLACE INTO database_meta VALUES(?,?,?)',['demo_seed','1','2026-08-20T00:00:00.000Z']);
  const pw = passwordHash('demo-careos-2026');
  const users = [['op-1','operator','operator@gyeotbom.demo','한서윤'],['fm-1','family','family1@gyeotbom.demo','김지연'],['fm-2','family','family2@gyeotbom.demo','박은수'],['fm-3','family','family3@gyeotbom.demo','이도현'],['fm-4','family','family4@gyeotbom.demo','최유진'],['fm-5','family','family5@gyeotbom.demo','정하늘'],['mg-1','manager','manager1@gyeotbom.demo','윤정희'],['mg-2','manager','manager2@gyeotbom.demo','서미경'],['mg-3','manager','manager3@gyeotbom.demo','강영수']];
  users.forEach((u) => put(db, 'INSERT INTO users VALUES(?,?,?,?,?,?,?)', [...u, pw, now(),1]));
  const homes = [['hh-1','김정숙 부모님 댁','서울특별시 성북구 길음동 오래된 골목 24길 18, 햇살빌라 202호','최은지'],['hh-2','박선우 부모님 댁','서울특별시 노원구 공릉로 51길 103, 푸른마을아파트 108동 1103호','최은지'],['hh-3','이영호 부모님 댁','서울특별시 강북구 삼양로 117길 44, 느티나무주택 1층','최은지'],['hh-4','최명자 부모님 댁','서울특별시 도봉구 방학로 17길 72, 한마음아파트 203동 904호','최은지'],['hh-5','정순자 부모님 댁','서울특별시 중랑구 용마산로 92길 11, 다정빌딩 3층','최은지']];
	  homes.forEach((h) => put(db, 'INSERT INTO households VALUES(?,?,?,?,1)', [h[0],h[1],encrypt(h[2]),h[3]]));
	  ['김정숙','박선우','이영호','최명자','정순자'].forEach((name,i) => { const n=i+1; put(db,'INSERT INTO care_recipients VALUES(?,?,?,?,?,1,1)',[`cr-${n}`,`hh-${n}`,name,encrypt('평소 산책과 시장 방문을 즐기십니다. 천천히 설명해 주세요.'),encrypt('현장 안전이 급하면 119에 먼저 연락하고 담당 코디네이터에게 알립니다.')]); put(db,'INSERT INTO family_members VALUES(?,?,?,?,?,1)',[`family-${n}`,`fm-${n}`,`hh-${n}`,'자녀',encrypt('010-0000-0000')]); put(db,'INSERT INTO consents VALUES(?,?,?,?,?,?,?,?,1)',[`consent-${n}`,`hh-${n}`,'서비스','v0.1','서면',now(),null,'op-1']); });
	  [['mg-1','서울 성북·강북','평일 오전·오후','생활동행 8년',1,22000,10000],['mg-2','서울 노원·도봉','평일 오전','병원동행 6년',1,23000,11000],['mg-3','서울 중랑·성북','주말 포함','지역 생활지원 5년',1,21000,10000]].forEach((m,i)=>{ put(db,'INSERT INTO managers VALUES(?,?,?,?,?,?,?,?,1)',[`manager-${i+1}`,m[0],m[1],m[2],encrypt(m[3]),m[4],m[5],m[6]]); put(db,'INSERT INTO manager_trainings VALUES(?,?,?,?)',[`training-${i+1}`,`manager-${i+1}`,'안전·보고 교육',now()]);});
  [['ct-1','안심방문','안부와 생활 일정 확인',1,0],['ct-2','안심방문','산책 또는 생활동행',2,0],['ct-3','안심방문','금지 업무: 의료 판단·처방·현금 관리',3,1],['ct-4','병원동행','출발 준비와 이동 지원',1,0],['ct-5','병원동행','접수·대기·수납·귀가 지원',2,0]].forEach((r)=>put(db,'INSERT INTO checklist_templates VALUES(?,?,?,?,?)',r));
	  const visits = [['v-1','hh-1','cr-1','안심방문',days(1),days(1.08),'assigned','mg-1'],['v-2','hh-2','cr-2','병원동행',days(2),days(2.12),'confirmed',null],['v-3','hh-3','cr-3','안심방문',days(-1),days(-.92),'completed','mg-2'],['v-4','hh-4','cr-4','안심방문',days(0),days(.08),'in_progress','mg-3'],['v-5','hh-5','cr-5','안심방문',days(4),days(4.08),'cancelled',null],['v-6','hh-1','cr-1','병원동행',days(8),days(8.12),'requested',null],['v-7','hh-2','cr-2','안심방문',days(-.1),days(-.02),'in_progress','mg-2'],['v-8','hh-5','cr-5','안심방문',days(-.5),days(-.42),'report_submitted','mg-3'],['v-9','hh-1','cr-1','안심방문',days(-2),days(-1.92),'completed','mg-1'],['v-10','hh-2','cr-2','안심방문',days(-3),days(-2.92),'report_submitted','mg-2']];
  visits.forEach(([id,hh,cr,service,start,end,status,manager])=>{put(db,'INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)',[id,hh,cr,service,start,end,status,null,encrypt('현관 앞에서 먼저 전화해 주세요. 긴 설명은 천천히 부탁드립니다.'),status==='completed'?start:null,status==='completed'?end:null,status==='completed'?75:0,status==='completed'?18:0,status==='completed'?2000:0]); if(manager) { const m=db.prepare('SELECT * FROM managers WHERE id=?').get(`manager-${manager.split('-')[1]}`); put(db,'INSERT INTO assignments VALUES(?,?,?,?,?,?)',[`as-${id}`,id,m.id,m.activity_rate,m.travel_rate,now()]); }});
  put(db,'INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)',['r-3','v-3','approved',encrypt('시장에 함께 들러 필요한 생활용품을 확인했습니다.'),encrypt('다음 주에도 같은 시간 방문을 희망하셨습니다.'),1,now(),now(),now(),'op-1',null]);
  put(db,'INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)',['r-4','v-4','draft',encrypt(''),encrypt(''),0,null,null,null,null,null]);
	  put(db,'INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)',['r-8','v-8','changes_requested',encrypt('산책과 생활 일정 확인을 기록했습니다.'),encrypt('다음 방문 시간을 다시 확인해 주세요.'),1,now(),null,null,null,'가족 전달 내용을 더 구체적으로 적어 주세요.']);
	  put(db,'INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)',['r-9','v-9','approved',encrypt('동네 산책과 다음 주 생활 일정을 확인했습니다.'),encrypt('다음 방문에도 산책을 이어가기로 했습니다.'),0,now(),now(),now(),'op-1',null]);
	  put(db,'INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)',['r-10','v-10','submitted',encrypt('산책과 안부를 확인했습니다.'),encrypt('다음 방문에는 병원 준비물을 함께 챙기겠습니다.'),0,now(),null,null,null,null]);
	  [['seed-check-31','v-3','ct-1'],['seed-check-32','v-3','ct-2'],['seed-check-91','v-9','ct-1'],['seed-check-92','v-9','ct-2']].forEach(([check,visit,template])=>put(db,'INSERT INTO checklist_responses VALUES(?,?,?,?,?)',[check,visit,template,1,now()]));
  put(db,'INSERT INTO satisfaction_responses VALUES(?,?,?,?,?,?)',['sat-3','r-3','fm-3',5,'있음',encrypt('차분한 설명이 좋았습니다.')]);
  put(db,'INSERT INTO incidents VALUES(?,?,?,?,?,?,?,?,?,?,?)',['i-demo','v-4','high','open','현장 확인 필요',encrypt('현장 확인이 필요해 운영자에게 도움을 요청했습니다.'),encrypt('운영자 내부 확인 메모 예시'),encrypt('담당 코디네이터가 상황을 확인하고 있습니다.'),'mg-3',null,null]);
  db.prepare("UPDATE visits SET status='incident_hold', held_from_status='in_progress' WHERE id='v-4'").run();
  put(db,'INSERT INTO incidents VALUES(?,?,?,?,?,?,?,?,?,?,?)',['i-resolved','v-3','medium','resolved','경미한 지연 확인',encrypt('도착이 예정보다 늦어져 확인했습니다.'),encrypt('교통 지연으로 5분 늦었습니다. 특별한 조치는 필요하지 않았습니다.'),encrypt('도착이 예정보다 조금 늦어졌으나 별다른 조치 없이 방문을 마쳤습니다.'),'mg-2',now(),encrypt('현장 확인 후 정상 종료했습니다.')]);
  put(db,'INSERT INTO manager_applications VALUES(?,?,?,?,?,?,?,?)',['ma-1','서울 성북구','평일 오후',encrypt('지역 봉사와 생활지원 경험'),encrypt('지역에서 어르신의 일상을 돕고 싶습니다.'),encrypt('010-0000-0000'),'submitted',days(90)]);
}
