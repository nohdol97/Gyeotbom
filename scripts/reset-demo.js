import { rmSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { openDb, isProductionDb } from '../src/db.js';
if(process.env.NODE_ENV==='production')throw new Error('운영 환경에서는 데모 초기화를 실행할 수 없습니다.');
const dataRoot=resolve(process.cwd(),'.data'),target=resolve(process.env.CAREOS_DB_PATH||resolve(dataRoot,'careos-v0-1-seeded.sqlite'));
if(!(target.startsWith(dataRoot+sep)||target.startsWith('/tmp'+sep))||!target.endsWith('.sqlite'))throw new Error('데모 SQLite 파일만 초기화할 수 있습니다.');
// NODE_ENV 검사와 경로 제한을 통과했더라도, 대상 DB 가 스스로 production 을 선언하면 지우지 않는다.
if(isProductionDb(target))throw new Error(`운영으로 표시된 데이터베이스입니다: ${target} (database_meta.environment=production). 데모 초기화는 이 파일을 삭제하므로 실행하지 않습니다.`);
rmSync(target,{force:true});const db=openDb(target);process.stdout.write(`합성 데모 시드 완료: 사용자 ${db.prepare('SELECT count(*) n FROM users').get().n}명, 가구 ${db.prepare('SELECT count(*) n FROM households').get().n}곳, 매니저 ${db.prepare('SELECT count(*) n FROM managers').get().n}명\n`);db.close();
