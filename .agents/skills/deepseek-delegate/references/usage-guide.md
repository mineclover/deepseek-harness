# DeepSeek Delegate 사용 가이드

`deepseek-delegate`는 **DeepSeek V4.1 Flash**를 실무 워커로 두고, **Antigravity(AGY: Gemini 4 Neon · Astra)** 및 **ACP Hub(DeepSeek · OpenCode · Codex)**와 역할을 분리해 협업하기 위한 크로스플랫폼(macOS · Linux · Windows) 위임·릴레이 도구입니다.

- 명령어 레퍼런스: [operations.md](operations.md)
- 릴레이 패킷·전파 규격: [relay-pipeline.md](relay-pipeline.md)
- TypeScript 인터페이스 SSOT: [src/contracts.mts](../src/contracts.mts)

---

## 1. 운영 역할 체계와 호출 경로

| 역할 | 담당 | 주요 업무 및 경계 |
| --- | --- | --- |
| 실무 처리 · 실행 | **DeepSeek V4.1 Flash** | 요구사항 수집·정리, 리서치, 근거 추출, 반복 작업, 확정된 설계의 코드 구현·테스트. **의도·목표·아키텍처를 임의로 확정하지 않음.** |
| 기획 · 문서화 | **Gemini 4 Neon (AGY)** | 1차 선택지 도출, 목표 구체화, 방향 설정, 기획안·결과 보고서 작성. **기술 아키텍처를 임의로 확정하지 않음.** |
| 아키텍처 · 기술 설계 | **Astra (AGY)** | 시스템 구조, 책임 분리, 인터페이스 계약, 의존성 설계, 기술적 적합성 검토. **상위 목표를 임의로 변경하지 않음.** |
| 의사결정 | **사용자** | 목표 확정, 방향 채택, 주요 설계 결정 승인 및 AGY 투입·전파 승인. |

| 작업 유형 | 권장 경로 |
| --- | --- |
| 단순 리서치 · 자료 정리 | DeepSeek (`--kind intake`) |
| 글쓰기 · 문서 작성 | Neon (AGY) |
| 조사 기반 기획 | DeepSeek (`intake`) → `pack --target neon` → 사람 → Neon |
| 신규 시스템 설계 | DeepSeek (`intake`) → `pack` → Neon → 사용자 확정 → Astra |
| 확정된 설계의 구현 | `dispatch --mode batch` → DeepSeek (`implement` + gate) |
| 구조적 문제 · 설계 변경 | Astra → `dispatch` → DeepSeek / ACP 클라이언트 |
| 결과 보고서 작성 | DeepSeek (`result` / `pack`) → Neon |

---

## 2. 최초 환경 세팅 (CC Switch 불필요)

DeepSeek Harness(`dsh`)는 `@deepseek-ai/dsh-llm-pi-ai/provider`를 통해 OpenCode Go와 `https://amr-link.open-design.ai/v1`에 직접 연결됩니다. 별도의 프록시나 스위처 앱을 설치하지 않아도 `opencode-go`(기본)와 `amr-link`(보조)가 함께 동작합니다.

### macOS / Linux

```sh
npm install -g @deepseek-ai/dsh@0.3.0-rc.3
dsh --version

# ~/.dsh (headless, acp, web, desktop) 구성 + AGY 스킬 마운트
node .agents/skills/deepseek-delegate/scripts/setup-dsh.mjs --mount-agy
```

### Windows (PowerShell)

```powershell
npm install -g @deepseek-ai/dsh@0.3.0-rc.3
dsh --version

git clone https://github.com/mineclover/deepseek-harness.git
node deepseek-harness\.agents\skills\deepseek-delegate\scripts\setup-dsh.mjs --mount-agy
```

- `--mount-agy`는 `~/.agents/skills/deepseek-delegate`와 `~/.gemini/config/skills/deepseek-delegate`에 링크를 생성합니다 (Windows에서는 관리자 권한 없이 생성되는 디렉터리 `junction` 사용).
- 기존 설정 파일이 있으면 덮어쓰기 전에 같은 위치에 `.bak` 백업을 남깁니다.

### API 키 등록 및 우선순위

`$DSH_HOME/.env` (macOS/Linux: `~/.dsh/.env`, Windows: `%USERPROFILE%\.dsh\.env`)에 필요한 키를 등록합니다. DSH Web/Desktop 설정 화면에서 저장한 `$DSH_HOME/.credentials.yaml`의 `refs:` 항목도 자동 인식합니다.

```env
OPENCODE_API_KEY=여기에_OPENCODE_키_입력
# 선택: AMR Link 병행 시
AMR_LINK_API_KEY=여기에_AMR_LINK_키_입력
```

조회 우선순위는 DSH 네이티브와 동일합니다: `$DSH_HOME/.credentials.yaml` (`refs`) → 실행 환경변수 → `$DSH_HOME/.env`.

### 모델 및 프로바이더 정책

| 프로바이더 | 기본 모델 | 사전 등록 모델 | 비고 |
| --- | --- | --- | --- |
| `opencode-go` (기본) | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` (서버 측 1214 매핑) | 기본 우선 라우트 (`OPENCODE_API_KEY`) |
| `amr-link` | `deepseek-v4.1-flash-1214` | `deepseek-v4.1-flash-1214` (32K 출력, 텍스트+이미지), `deepseek-v4.1-flash` (128K), `deepseek-v4.1-flash-eco` (128K) | Flash 전용 (`deepseek-v4-pro` 미등록); `--provider amr-link` 또는 `DSD_PROVIDER=amr-link`로 전환 |

적용 확인:

```sh
dsh --profile headless --dump-config
node <skill-dir>/scripts/dsd.mjs usage
```

---

## 3. 실전 워크플로 레시피

### A. 의사결정 수집 · 정제 → AGY 투입 → 재전파 (전체 릴레이)

```sh
# 1. 수집 태스크 생성 (read-only 전용 brief-intake.md 템플릿 자동 생성)
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo new intake-auth --kind intake
# 반환된 brief.md에 조사 범위와 질문을 채워 넣은 뒤 실행
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo run intake-auth -C /path/to/repo

# (여러 저장소/모듈을 동시에 수집할 때는 batch.json에 "kind": "intake"로 최대 8슬롯 병렬 실행)
node <skill-dir>/scripts/dsd.mjs batch intake-batch.json

# 2. 수집 결과를 AGY 투입용 단일 핸드오프 패킷(.md + .json)으로 묶기
node <skill-dir>/scripts/dsd.mjs pack --batch intake-01 --target neon --output handoff-neon.md
# 또는 개별 태스크 지정:
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo pack --tasks intake-auth --target astra -o handoff-astra.md
```

3. **사람이 `handoff-neon.md` 또는 `handoff-astra.md`를 AGY에 직접 투입**해 기획(Neon) 또는 아키텍처(Astra)를 확정합니다.
4. 확정된 응답(내부에 `"schema": "dsd-dispatch-spec/v1"` `json` 펜스 블록 포함, 또는 독립 `.json` 파일)을 `dispatch-plan.md`로 저장합니다.
5. **확정 결과를 워커/ACP 클라이언트로 재전파**합니다:

```sh
# 5a. DeepSeek Headless 배치로 브리프 + batch.json 생성만 미리 확인
node <skill-dir>/scripts/dsd.mjs dispatch dispatch-plan.md --mode batch --dry-run
node <skill-dir>/scripts/dsd.mjs dispatch dispatch-plan.md --mode batch

# 즉시 배치 실행까지 진행하려면 --execute 추가
node <skill-dir>/scripts/dsd.mjs dispatch dispatch-plan.md --mode batch --execute

# 5b. ACP Hub (DeepSeek / OpenCode / Codex)로 멱등 전파
node <skill-dir>/scripts/dsd.mjs dispatch dispatch-plan.md --mode acp \
  --hub-url http://127.0.0.1:4358 --dry-run
node <skill-dir>/scripts/dsd.mjs dispatch dispatch-plan.md --mode acp \
  --hub-url http://127.0.0.1:4358
```

### B. 단건 구현 · 리뷰 · 진단 · 후속 수정

```sh
# 1. 메인 체크아웃에서 바로 태스크 생성 (기본값: 별도 워크트리 분리 불필요)
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo new fix-parser --kind implement
# brief.md 작성 후 실행 (-C 생략 시 프로젝트 메인 체크아웃 사용 · 미추적/기존 수정 파일 허용)
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo run fix-parser
# 격리가 필요할 때만 선택 지정: -C /path/to/worktree 또는 --require-clean
# 자동 리트라이 횟수/대기시간 조정 시: --max-retries 3 --retry-delay 5 (끄려면 --max-retries 0)

# 2. 상태 및 결과 확인 (반드시 diff.patch와 독립 테스트로 검증)
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo status fix-parser
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo result fix-parser

# 3. 같은 세션에서 추가 수정 지시
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo followup fix-parser --brief /path/to/followup.md

# 4. 실행 중단
node <skill-dir>/scripts/dsd.mjs -P /path/to/repo cancel fix-parser
```

### C. File-as-Queue 1틱 레인 실행 및 `proposed_plan` AGY 승인 브리지

`divination-knowledge-md-meta`처럼 `worker_handoff/` 큐가 구성된 저장소에서는 1틱 실행과 Fail-Closed 승인 브리지를 바로 연결할 수 있습니다 (전체 5트랙 라우팅은 [pipeline-router](../../pipeline-router/SKILL.md) 참고):

```sh
# 1. PAUSE 확인(0토큰) -> LANE_AUTO_CONTENT.md 1회 수행 후 종료 (먼저 --dry-run으로 검증 가능)
node <skill-dir>/scripts/dsd.mjs lane-tick \
  --root /path/to/queue-repo \
  --lane LANE_AUTO_CONTENT.md --dry-run

node <skill-dir>/scripts/dsd.mjs lane-tick \
  --root /path/to/queue-repo \
  --lane LANE_AUTO_CONTENT.md

# 2. 보호 디렉터리 수정으로 Fail-Closed 보류된 plans/*.proposed.json 을 AGY(Astra/Neon) 승인 패킷으로 추출
node <skill-dir>/scripts/dsd.mjs pack-plans \
  --root /path/to/queue-repo \
  --target astra \
  --output /tmp/agy-plan-approval.md
```

Push ACP 브로커(`@writing-workspace/acp-file-queue`)로 직접 돌릴 때는 `--agent deepseek` 프리셋을 사용합니다:

```sh
node <acp-file-queue>/src/cli.ts probe --root /path/to/queue-repo --agent deepseek
node <acp-file-queue>/src/cli.ts run --role maker --root /path/to/queue-repo --agent deepseek --max-tasks 1
```

### D. 오케스트레이션 착수 준비도 점검 (`readiness` — 입력 창구 무관)

로컬 레포 문서, Obsidian/Drive/Notion 문서, ChatGPT Space 미러 등 어떤 경로로 계획이 들어오든 동일한 **5대 Readiness Gate**로 점검합니다 (ChatGPT Space는 여러 입력 창구 중 하나의 어댑터입니다):

```sh
# 1. 임의의 로컬 레포 (+ 선택적 외부 계획 문서) 준비도 점검 및 AGY 패킷 생성
node <skill-dir>/scripts/dsd.mjs readiness \
  --root /path/to/repo \
  --source /path/to/plan.md \
  --run --target neon --output /tmp/repo-readiness.md

# 2. ChatGPT Space 창구 어댑터 사용 시 (0토큰 현황표 / 개별 Space 점검)
node <skill-dir>/scripts/dsd.mjs readiness --all-spaces
node <skill-dir>/scripts/dsd.mjs readiness \
  --space agent-orchestration \
  --run --target neon --output /tmp/agent-orchestration-readiness.md
```

### E. 쿼터 확인 및 프로바이더 전환

```sh
# OpenCode Go 실시간 잔여 쿼터(5시간/주간/월간) + 양쪽 키 준비 상태 확인
node <skill-dir>/scripts/dsd.mjs usage
```

- `opencode-go`: API 키로 `https://opencode.ai/zen/go/v1/usage` 실시간 조회 가능
- `amr-link`: API 키 전용 잔여량 엔드포인트 미제공 → `https://open-design.ai/cloud/dashboard`에서 확인
- 특정 태스크만 OpenCode Go로 보낼 때: `dsd.mjs -P PROJECT new NAME --provider opencode-go`

---

## 4. TypeScript 인터페이스 관리 및 재빌드

스킬의 모든 소스와 인터페이스는 `src/*.mts`에서 관리하며, `tsc`로 빌드하면 제로 의존성 런타임(`scripts/*.mjs`)과 타입 선언(`scripts/*.d.mts`)이 함께 생성됩니다.

```sh
# 저장소 루트에서 실행
./node_modules/.bin/tsc -p .agents/skills/deepseek-delegate/tsconfig.json --noEmit
./node_modules/.bin/tsc -p .agents/skills/deepseek-delegate/tsconfig.json
node --test .agents/skills/deepseek-delegate/test/*.test.mjs
```

외부 TypeScript 모듈에서 계약을 가져다 쓸 때는 [package.json](../package.json)의 `exports`(`./contracts`, `./relay`, `./retry`, `./batch`, `./platform`, `./headless-reports`)를 참조합니다.

---

## 5. 자주 겪는 문제와 해결

| 증상 | 원인 및 해결 |
| --- | --- |
| `Set AMR_LINK_API_KEY in ...` | `$DSH_HOME/.env` 또는 `$DSH_HOME/.credentials.yaml`에 `AMR_LINK_API_KEY`를 추가합니다. |
| Windows에서 `dsh` 실행 실패 (`ENOENT` / `EINVAL`) | 글로벌 npm `dsh.cmd`가 `PATH`에 있는지 확인하세요. `platform.mjs`가 `.cmd` 심을 자동 언래핑하며, 필요 시 `DSH_BIN` 환경변수로 직접 지정할 수 있습니다. |
| `Start a new task from a clean checkout` | `--require-clean` 옵션을 지정했거나 `run-headless.mjs`를 직접 저수준 옵션으로 호출한 경우입니다. 기본 `dsd.mjs run`은 메인 체크아웃의 기존 수정·미추적 파일을 허용합니다(`implement`는 `--allow-dirty`, 읽기 전용은 `--inspect-changes`). 이어서 수정할 때는 `followup`을 사용하세요. |
| `A run owns this task` (`run.lock` 잔류) | `status NAME`으로 실제 실행 중인지 확인하고, 프로세스가 완전히 종료된 경우에만 작업 상태 디렉터리의 `run.lock`을 정리합니다. |
| 장시간 실행 상태 확인 | 기본 실행 시간 제한은 없습니다. `status` 또는 `batch-status`로 관찰하고 필요할 때 `cancel`로 중지합니다. 시간 제한이 필요한 작업에는 `--timeout SECONDS` 또는 배치 태스크의 `timeout`을 명시합니다. |
| 실행 실패 또는 완료 전 세션 조기 종료 | `run`, `followup`, `batch` 모두 기본적으로 최대 2회 자동 리트라이합니다(지수 백오프 3초→6초). 세션 ID가 이미 기록됐으면 같은 세션을 자동 `--resume`해 이어서 완료하며, 세션 생성 전 크래시면 새로 재시도합니다. 인증/쿼터 오류(`AUTH`/`QUOTA`), 수동 취소, 명시적 `--timeout`, `commit` 모드는 안전을 위해 즉시 중단합니다. |
