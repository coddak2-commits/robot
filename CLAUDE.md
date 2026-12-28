# FR3-WMS U셀 용접 자동화 (VoT)

2026-12-28 갱신 (앱 1.1.396 기준). 지금 상태·남은 일은 `HANDOFF.md`, 버전별 상세·결정 기록은 claude.ai 프로젝트 "협동 로봇" 문서(`claude/handoff_*.md` 등).

## 반드시 지킬 것

- **빌드/릴리즈 전 확인**: `git status`, `git rev-parse HEAD`, `git rev-parse origin/main`. HEAD 가 origin/main 과 다르면 원인 파악 전까지 릴리즈 금지.
- **수정 후 반드시 커밋**: `git add -A` → `git commit -F commit_msg_1.1.X.txt` → `git push` → `.\release.ps1 ...`. 디스크만 고치고 커밋 안 하는 것 금지.
  - 2026-09-11 사고: 롤백을 git 이 아니라 파일 덮어쓰기로 한 뒤 몇 달간 커밋 없이 태그만 새로 붙여, 배포본에서 `WELD_BATCH_SPEED_SCALE_VERTICAL/HORIZONTAL`(배치 용접 속도 보정)이 빠짐 → 실제 용접 중 이동이 3~6배 빨라져 비상정지 3회·용접 불량. 마지막으로 git 에 제대로 기록된 지점은 태그 v1.1.74(`16db3dd`).
- **터치센싱 동일좌표 스킵 로직**(`touchSensing.ts` 의 `isSameTcpPosition`/`samePositionAsPrev`)은 없애지 말 것. 실제 충돌 원인이었고 2026-09-11 에 "접근 오프셋 이동만 생략, 정확 위치 이동은 항상 실행"으로 고침.
- **Fairino WebApp 툴 좌표 3번 값 건드리지 말 것** (토치 TCP 8.634 / 204.057 / 298.694 / 0 / 0 / 0).
- **노트북과 펜던트 동시 운전 금지** (제어기 한 대).
- **버전 번호는 추측하지 말고 파일에서 확인.**
- **파일 수정 절차(Claude)**: stage → CRLF·BOM 그대로 편집 → commit_files → 다시 stage 해서 대조. 오래된 복사본에 패치하면 이전 변경이 날아감(1.1.232 의 touch_offset_depth_z 를 두 번 날린 적 있음).
- 코드 수정은 사용자 승인 뒤에. 한 번에 한 주제.

## 버전 올리기·릴리즈

- 버전 3곳을 같은 값으로:
  - `robot-front/src/lib/index.ts` `APP_VERSION`
  - `installer.iss` `MyAppVersion`
  - `robot-core/src/robot_core_all.cpp` `APP_VERSION_STRING`
- 레포 맨 위에 `release_notes_1.1.X.txt`(UTF-8 BOM, CRLF), `commit_msg_1.1.X.txt`(CRLF, 끝에 Co-Authored-By 줄)
- 릴리즈(사무실 PC PowerShell): `.\release.ps1 -Version 1.1.X -NotesFile release_notes_1.1.X.txt`
  - robot-core 빌드 → robot-front 빌드 → Inno Setup → SHA256 → GitHub Release. 노트북은 앱 자동 업데이트로 받음
  - 태그가 남아 있으면 `gh release delete v1.1.X --yes --cleanup-tag` 후 다시
- 펜던트 묶음(릴리즈 뒤): `dist\pendant\pendant-update-1.1.X.tar.gz` 안에 `pendant-update-1.1.X/`
  - `www/` = robot-front/build 의 asset-manifest.json, index.html, static/css/main.*.css, static/js/main.*.js, main.*.js.LICENSE.txt (.map 제외)
  - `robot-core/src/robot_core_all.cpp`, `robot-core/include/robot_core_all.h`
  - 펜던트에서 설정 > 업데이트 > 'USB 업데이트 (펜던트)'로 설치(USB 맨 위에 파일). 누적이라 최신 하나만 넣으면 됨
  - 이 버튼은 www + 코어만 바꿈. robot-back 은 `dist\pendant\robot-back-pendant.tar.gz` 따로(바뀐 파일만 묶어 터미널로 `~/vot` 에 풀고 `sudo systemctl restart vot-back`, 예: 1.1.386 `robot-back-gap8-1.1.386.tar.gz`)
- 노트북 robot-back 은 exe(`robot-back\dist\robot-back.exe`). `release.ps1` 은 robot-back 을 빌드하지 않으므로 robot-back 을 고친 버전은 릴리즈 전 `robot-back` 폴더에서 `.\venv\Scripts\pyinstaller.exe robot-back.spec --noconfirm`
- DB 를 바꾸는 변경이면 `database/migrations/` 에 번호 붙여 추가, 각 기계 DB 에 먼저 반영, `database/DB_STATE.md` 갱신 (마지막 표 추가는 1.1.343 `app_state`, 코어가 켜질 때 자동 생성. 021 은 수직 gap 1~6 데이터 행)

## PowerShell·DB 주의

- 명령은 PowerShell 기준, `&&` 쓰지 말고 줄을 나눔(앞 명령 실패해도 진행돼 stale 빌드가 배포된 적 있음)
- `.bat` 는 탐색기 더블클릭 말고 PowerShell 에서 `cd` 후 `.\xxx.bat` (에러 나면 창이 바로 닫힘)
- `<` 리다이렉션 불가. mysql 은 `-e` 로 넘기고 비밀번호는 `-p` 대화형. SQL 은 PowerShell 이 아니라 MariaDB 프롬프트 안에서
- mysqldump 는 `>` 대신 `--result-file=` (`>` 는 UTF-16 으로 저장돼 한글이 깨짐)
- 작업 목록이 비어 보이면 DB 연결부터 의심 (`/teaching/jobs` 는 DB 가 끊겨도 200 + 빈 배열)

## 구성

| 폴더 | 내용 | 포트 |
|---|---|---|
| `robot-core` | C++ (Fairino SDK). HTTP 서버가 robot-front 빌드도 같이 서빙 | 8080 HTTP, ZMQ 5555/5556 (펜던트는 5557/5558) |
| `robot-back` | FastAPI. gap 파라미터 조회(`app/api/params.py`, `app/utils/interpolation.py`) | 8000 |
| `robot-front` | React/TypeScript | 개발 시 3000 |
| `database` | 스키마, 마이그레이션 001~022, `DB_STATE.md` | MariaDB 3306, DB `robot_welding` |

- 로봇 Fairino FR3 (제어기 192.168.58.2, WebApp v3.9.8 / CTL V3.9.35-QX). 용접기 MEGMEET Dex2 500M (아날로그 DB25, 시너직)
- Windows 빌드: robot-core 는 VS2022 `build_unity.bat`, SDK `fairino-cpp-sdk-main/windows/libfairino`. 펜던트(리눅스)는 같은 소스를 펜던트에서 `build_linux.sh` 로 빌드(SDK arm3588)

## 기계

| 기계 | 용도 | 비고 |
|---|---|---|
| 사무실 PC (D113964) | 빌드·릴리즈 전용, 레포 `C:\Users\D113964\Desktop\git\robot` | 보안상 USB 못 꽂음, zip 메일 불가. 파일은 구글 드라이브 → 노트북 → USB |
| 노트북 (Administrator) | 현장 운전·USB 작업 | MariaDB 12.2 서버(12.3 도 깔려 있지만 안 씀). 자동 업데이트 |
| 펜던트 A·B | 현장 운전(작업자는 펜던트만 씀) | Fairino 정품 FR-HMI, RK3588 Debian 11, IP 192.168.58.77, 인터넷 없음. `~/vot` 에 코어·robot-back·www, 서비스 `vot-core`·`vot-back`, MariaDB 10.5. B 는 A 복제(`dist\pendant\pendant-clone\`) |

- 기계마다 DB 가 따로다. 덮어쓰면 병합이 아니라 한쪽을 버리는 것
- 펜던트는 DB 자동 백업(하루 첫 코어 시작 1분 뒤, `~/vot/db-backup` 10개), 설정 > 업데이트에서 USB 백업·복원
- 펜던트 USB 작업 명령 끝에는 항상 `cd ~ && sync && sudo umount /mnt/usb`
- 펜던트 운용 상세(경로, 서비스, 수동 업데이트, 복제, 자주 난 문제): 프로젝트 문서 `claude/pendant-fr-hmi.md`

## 용접 구성 (4파트, 수평 먼저)

- 순서: [P4,P5,P6] 수평 좌 → [P3,P2,P1] 수직 좌 → [P10,P11,P12] 수평 우 → [P9,P8,P7] 수직 우
- 수평 2패스(DB 없이 화면 값): 1패스 → 같은 쪽 수직 → 2패스(홈 경유). 왼쪽·오른쪽 따로 켬(1.1.396)
- 수직 2패스(1.1.379, 시험용): 같은 쪽 수직 1패스 바로 뒤(위에서 빠짐 → 홈 → 아래에서 다시 진입). 왼쪽·오른쪽 따로(1.1.389)
- 펜던트: 2패스는 U셀 그림 위 파트별 파란 체크, 파트 체크 끄면 '제외'. '2패스만'은 켜진 2패스만 하고 1패스는 전부 안 함(2패스 중 오류 때 다시 하기용). 2패스 조건 버튼·1패스 위치 표시는 관리자만(1.1.396)
- 2패스 조건·수평 1패스 위치(기본 -3.8mm)는 DB 없음. 1패스 위치는 기기 localStorage `vot.horizontalFirstPassShift.v2`, 펜던트는 재부팅하면 기본값
- 파트 조건은 그 파트 첫 포인트에서 읽힘. 펜던트는 용접 시작 때 gap 으로 DB 조회해 파트 전체에 덮어씀
  - gap 박스: 수평 4-6(P4 저장), 10-12(P10 저장), 수직 1-3(P2 저장), 7-9(P8 저장). 0~8 정수(1.1.386). 7·8 행은 안 넣음 → 조회는 바로 아래(6) 행 값
  - 판 두께는 펜던트 20 고정. 다른 두께 행은 비활성(조회는 행 없으면 ±20% 가까운 두께)
- 토치 자세는 실행 때 자동으로 맞춤(티칭 값은 그대로)
  - 오른쪽 = 왼쪽 좌우 대칭(1.1.391, P10/11/12 ← P4/5/6, P9/8/7 ← P3/2/1, 위치·롤은 오른쪽 티칭 그대로)
  - 수평 P5·P6 = P4 자세, P11·P12 = P10 자세(1.1.394, 위치 그대로)
  - 포인트마다 IK 확인, 안 되면 그 파트만 티칭 자세(로그 `welding.rightMirror.skip`, `welding.horizontalHold.skip`)
- 위빙은 전부 평면 삼각파. 아크 트래킹은 수직 파트만(위빙 있을 때). 설정(기준 샘플링·보정 시작 주기)은 설정 화면, 기기마다 `welding_config`
- 속도: 용접 구간 = 포인트 cpm, 명령% = (cpm/15)×0.431 × 오버라이드. 용접 사이 이동 40%(`MANUAL_SPEED_FOR_WELD`), 수직 끝 → 홈 팔 접기 35%(`VERTICAL_END_HOME_JOINT_SPEED`), 가속도는 코어에서 100 고정
- P7 끝 → 홈: 뒤로 60mm(거부 시 45 → 30) 속도 15·가속 50 → P8 높이까지 관절 이동 15%(1.1.395, 안 되면 직선 15/50) → 팔 접기 → J1 회전(`moveStopCheck.ts` `moveHomeFromP7ViaP8`)
- J6 는 ±180 경계라 작업마다 티칭 숫자 부호가 갈림. P7 J6 가 +쪽이면 홈(-174.5)으로 접을 때 약 355도 돎(펜던트 12-23 작업)
- 와이어 스틱아웃 25mm 로 맞추고 터치센싱

## 주요 코드 위치

- 펜던트 화면: `robot-front/src/pages/pendant/index.tsx` (SEGMENTS_4PART, PART_GAP_MAP_4PART, startWithGapLookup)
- 용접부 선택(셀) 화면: `robot-front/src/pages/UcellSelect/index.tsx`, `hooks/useWeldingHandlers.ts`, `components/TeachingTabContent.tsx`
- 용접 실행: `robot-front/src/pages/UcellSelect/hooks/weldingCore/weldingExecution.ts`
- 터치센싱: `.../weldingCore/touchSensing.ts`, 이동·홈 복귀: `.../weldingCore/moveStopCheck.ts`
- 알람 이름·조치: `robot-front/src/lib/robotAlarmGuide.ts`, 도움말: `robot-front/src/pages/main/HelpModal.tsx`
- 설정 화면: `robot-front/src/pages/settings/` (USB 업데이트·DB 백업·로그 내보내기)
- 코어: `robot-core/src/robot_core_all.cpp`, `robot-core/include/robot_core_all.h`
- 라우트·권한: `robot-front/src/router/index.tsx` (계정은 관리자·작업자만, 펜던트·메뉴 화면은 공통 틀 밖)

## 문서

- `HANDOFF.md`: 지금 상태와 남은 일
- `docs/`: 2026-09~10 인수인계·분석 기록 (`HANDOFF-2026-09-09.md` 등, 지금 코드와 다른 내용 많음)
- claude.ai 프로젝트 "협동 로봇": `claude/handoff_2026-12-22.md`(최신 인수인계), `claude/handoff_2026-12-11.md`, `claude/vertical-two-pass.md`, `claude/removed-settings.md`(화면에서 뺀 설정), `claude/fairino-error-codes.md`, `claude/pendant-*.md` 등
