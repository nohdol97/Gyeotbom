# CareOS v0.1 운영 레퍼런스

## 데이터와 개인정보

`users`, `households`, `care_recipients`, `family_members`, `managers`, `manager_trainings`, `consents`, `service_requests`, `manager_applications`, `visits`, `assignments`, `checklist_templates`, `checklist_responses`, `visit_reports`, `satisfaction_responses`, `incidents`, `audit_events`, `sessions`가 공통 SQLite에 있다. 전화, 주소, 비상절차, 요청·보고·사고 자유서술은 AES-256-GCM 암호문이다.

개발 키는 Git에서 제외한 `.data/development-key`에 자동 생성한다. 운영에서는 base64 32바이트 `CAREOS_ENCRYPTION_KEY`를 비밀 주입으로 제공한다. 운영 DB는 `environment=production`, `demo_seed=0` 부트스트랩 마커가 있어야 하며 개발 시드·데모 계정이 있으면 시작을 거부한다. 상담 신청은 180일, 매니저 지원은 90일 보존 가설을 기록하고 운영 화면에서 만료 삭제 대상을 미리 보여주되 법률 검토 전 자동 삭제하지 않는다.

## 권한

| 역할 | 읽기 | 쓰기 |
|---|---|---|
| 보호자 | 연결된 가구·부모님·일정·공개 활동 기록 | 시작 전 요청, 본인 만족도 |
| 곁봄 매니저 | 활성 배정의 최소 필요정보와 본인 기록 | 시작·초안·제출·종료·사고 신고 |
| 운영자 | 전체 운영 데이터·감사·KPI | 등록·배정·공개·사고 해결·CSV |

관계 검사는 링크 숨김이 아닌 서버의 가구 연결과 배정 조회로 수행한다. 보호자에게 내부 사고 메모와 매니저 연락처를, 매니저에게 다른 가구·보호자 불필요 연락처를 보내지 않는다.

## 상태와 감사

방문 정상 흐름은 `requested → confirmed → assigned → in_progress → report_submitted → completed`다. `cancelled`은 시작 전 상태에서만 가능하다. 사고가 열리면 `incident_hold`와 이전 상태를 기록하며 운영자가 해결 사유를 남긴 뒤에만 이전 상태 또는 취소로 갈 수 있다. `incident_hold → completed`는 금지다.

활동 기록은 `draft → submitted → changes_requested → submitted → approved`다. `approved`와 `published_at`은 운영자 공개 동작에서만 설정한다. 배정·상태·공개·사고·동의 변경은 행위자, 역할, 대상, 전후 상태, 사유 코드, 시각만 감사한다.

## 시드와 데모

서버 첫 시작은 합성 운영자 1명, 매니저 3명, 가구·보호자 5명, 긴 주소·요청, 모든 방문 상태, 승인·초안·수정요청 활동 기록, 만족도·사고 예시를 결정적인 기준 시각으로 생성한다. 모든 연락처와 이름은 데모용 합성 데이터다. `npm run db:reset`은 `.data/*.sqlite`만, `CAREOS_DB_PATH=/tmp/name.sqlite npm run db:reset`은 해당 임시 합성 DB만 초기화·재시드한다. 운영에서는 명령이 거부된다.

운영 최초 한 번만 새 빈 DB에서 `CAREOS_BOOTSTRAP_PRODUCTION=1`, `CAREOS_BOOTSTRAP_OPERATOR_EMAIL`, 12자 이상 `CAREOS_BOOTSTRAP_OPERATOR_PASSWORD`를 키와 함께 주입한다. 성공 뒤 부트스트랩 세 환경변수를 제거하고 실제 비밀 관리·계정 회수 절차로 전환한다.

## KPI와 CSV

운영자는 상태 수, 미배정, 보고 대기, 사고, 활동·이동시간, 만족도와 서비스별 원가를 원인 목록으로 이동해 확인한다. 추정 완전원가는 `실제 활동분×배정 활동 단가/60 + 이동분×배정 이동 단가/60 + 직접비`다. CSV는 UTF-8 BOM을 붙이고 `=`, `+`, `-`, `@`로 시작하는 셀 앞에 작은따옴표를 붙인다.

## 실제 운영 전 외부 설정

TLS·도메인, 실전화·긴급 연락 체계, 인증·알림 공급자, 환경변수 키 주입, 암호화 백업·복구, 개인정보 처리방침·동의 문서와 법률 검토 보존기간을 확정해야 한다.
