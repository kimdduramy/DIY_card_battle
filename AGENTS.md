# 에이전트 작업 안내

## 가장 먼저 확인할 내용

모든 작업은 이 문서의 폴더 구조를 먼저 확인한 뒤 시작합니다.

- 게임 규칙이 필요할 때는 `docs/reference/카드게임_규칙_초안_목차포함.md`의 목차를 먼저 보고, 작업과 관련된 절만 읽습니다.
- 기존 작업을 이어받는 에이전트는 이 문서 다음으로 `docs/HANDOFF.md`를 읽습니다.
- 전체 규칙 문서를 매번 전부 읽지 않습니다.
- 프론트엔드 디자인 작업을 할 때는 `docs/reference/DESIGN_PRINCIPLES.md`를 참고합니다.
- 화면 구성과 이동은 `app/page.tsx`에서 확인합니다.
- 디자인은 `app/globals.css`에서 확인합니다.
- 공통 문서 정보는 `app/layout.tsx`에서 확인합니다.
- 요청과 관계없는 초기 템플릿 파일은 수정하지 않습니다.
- 새 서버 띄우기 전에 기존 node 프로세스 있는지 먼저 확인하고, 있으면 끄고 나서 새로 띄워줘

## 프로젝트 폴더 구조

```text
DIY_card_game/
├─ AGENTS.md                    # 가장 먼저 읽는 작업·구조 안내서
├─ app/                         # 현재 프론트엔드
│  ├─ page.tsx                  # 시작·카드 제작·방 만들기·방 입장 화면 이동
│  ├─ gameplay.tsx              # 온라인 게임 필드와 가짜 데이터 1인 전투 검증 화면
│  ├─ player-help.tsx           # 메인 화면에서 여는 플레이어 규칙 도움말
│  ├─ room-client.ts            # 방·게임 API 요청과 폴링용 데이터 형식
│  ├─ card-client.ts            # 구조화 카드 후보 확정 API 요청·응답 형식
│  ├─ globals.css               # 전체 화면 디자인과 반응형 스타일
│  ├─ layout.tsx                # 공통 레이아웃과 사이트 정보
│  ├─ chatgpt-auth.ts           # 초기 템플릿 제공 파일
│  └─ api/rooms/                # 로컬 룸 생성·참가·조회·준비 상태 API
│  └─ api/cards/                # AI 구조화 카드 결과 검증·관리자 대기열 조회 API
│  └─ api/health/               # Render 헬스체크 API
│
├─ docs/
│  ├─ HANDOFF.md                 # 기존 구현 현황·제한·다음 작업 인수인계
│  ├─ 플레이어용_게임_규칙.md    # 전문 용어를 줄인 실제 참가자용 게임 규칙서
│  └─ reference/                # 규칙 등 참고용 원문 보관
│     ├─ 카드게임_규칙_초안_목차포함.md
│     ├─ DESIGN_PRINCIPLES.md    # 프론트엔드 디자인 참고 원칙
│     └─ GEMINI_EXPERIMENT_LOG.md # 실제 Gemini 호출 횟수·결과·후속 조치
│
├─ lib/
│  ├─ game/
│  │  ├─ card-classifier.mjs    # 카드 전부를 AI 호출 1회로 약·중·강 분류, 한도 대기·모델 전환
│  │  ├─ card-batch.mjs         # AI 분류를 실행 데이터로 변환하고 스탯·고정턴 계산
│  │  ├─ ability-tiers.mjs      # 약·중·강별 실제 수치와 예산 점수 표
│  │  ├─ balance-limits.mjs     # 한 턴 최대 피해·버프 중첩 등 밸런스 상한
│  │  ├─ development-card-generator.mjs # AI 호출 없는 개발 모드 고정 분류
│  │  ├─ gemini-usage.mjs       # 서버 실행 중 카드 AI 실제 HTTP 요청 횟수 집계
│  │  ├─ card-library.mjs       # 슬롯 비종속 보관함·참조 스냅샷·덱 배치 검증
│  │  ├─ core.mjs               # 전투·파워 스코어·카드 후보 계산 순수 함수
│  │  ├─ ability-review.mjs     # 미확정 능력 검토·계수 승인 저장소 로직
│  │  ├─ ability-runtime.mjs    # 자유 문장 능력 실행 스키마·검증·결정론적 실행
│  │  ├─ card-creation.mjs      # AI 구조화 카드 결과의 슬롯·능력·예산 확정 검증
│  │  ├─ card-creation-store.mjs # 카드 생성 검토 대기열을 공유하는 로컬 저장소
│  │  ├─ engine.mjs             # 덱·드로우·핸드·필드·턴 보조 순수 함수
│  │  ├─ default-deck.mjs       # 모든 플레이어에게 제공하는 고정 기본 테스트 덱
│  │  └─ session.mjs            # 온라인 게임 시작 상태·개인별 공개 데이터 생성
│  └─ room/
│     └─ store.mjs              # 임시 메모리 룸 저장소와 참가자 상태 로직
│
├─ db/                          # 초기 템플릿의 데이터베이스 영역
├─ drizzle/                     # 초기 템플릿의 데이터베이스 설정
├─ examples/                    # 초기 템플릿 예제
├─ public/                      # 정적 파일
│  ├─ manifest.json            # 모바일 홈 화면 설치용 웹 앱 정보
│  ├─ icon-192.png              # Android/PWA 앱 아이콘
│  ├─ icon-512.png              # 고해상도 PWA 앱 아이콘
│  ├─ icon-maskable-512.png     # Android 마스커블 앱 아이콘
│  └─ apple-touch-icon.png      # iOS 홈 화면 앱 아이콘
├─ tests/
│  ├─ game-core.test.mjs        # 핵심 게임 규칙 자동 검증
│  ├─ ability-review.test.mjs   # 미확정 능력 반려·승인 검증
│  ├─ ability-runtime.test.mjs  # 능력 실행 스키마·정렬·진화 실행 검증
│  ├─ card-intent.test.mjs      # 제작 원문과 AI 행동 분류의 명시적 불일치 검증
│  ├─ card-classifier.test.mjs  # 일괄 분류·한도 재시도·모델 전환·등급표 검증
│  ├─ balance-limits.test.mjs   # 한 턴 상한·버프 중첩·수치 조작 차단 검증
│  ├─ card-creation.test.mjs    # 구조화 카드 생성 결과·반려 대기열 검증
│  ├─ game-engine.test.mjs      # 덱·드로우·필드 진행 규칙 자동 검증
│  ├─ default-deck.test.mjs      # 기본 테스트 덱 구성·복제·표시 체력 검증
│  ├─ game-session.test.mjs      # 온라인 시작 핸드·공용 상태·비공개 정보 검증
│  ├─ room-store.test.mjs       # 방 생성·참가·준비·퇴장 로직 검증
│  └─ rendered-html.test.mjs    # 초기 템플릿 렌더링 테스트
├─ worker/                      # 배포 실행 영역
│
├─ package.json                 # 실행 명령과 패키지 목록
├─ render.yaml                  # Render Blueprint 서비스·비밀값·헬스체크 설정
├─ vite.config.ts               # 웹 빌드 설정
└─ tsconfig.json                # TypeScript 설정
```

## 기본적으로 확인하지 않을 폴더

`node_modules/`, `build/`, `.next/`, `dist/`, `.git/`은 의존성·빌드 결과·버전 관리 데이터이므로 관련 문제가 있을 때만 확인합니다.

## 실행 및 배포 권한

- 로컬 빌드, 로컬 실행, 로컬 테스트는 별도 확인 없이 진행할 수 있습니다.
- `git push`는 실행 전에 반드시 사용자에게 물어보고 승인을 받습니다.
- Render 실배포는 실행 전에 반드시 사용자에게 물어보고 승인을 받습니다.
- 환경변수의 추가·수정·삭제는 작업 전에 반드시 사용자에게 물어보고 승인을 받습니다.
- 아직 뼈대만 있는 단계에서는 실배포 테스트를 제안하지 않고 로컬 확인으로 대체합니다.

##  마지막으로

-  파일을 만들거나 폴더구조에 변경이 생겼을 시 구조를 몰라도 확인에 문제가 없는 경우를 제외하고는 항상 이 파일에 변경사항을 수정해야합니다.
