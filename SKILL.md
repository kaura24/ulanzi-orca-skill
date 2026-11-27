---
name: ulanzi-orca-skill
description: Use for Ulanzi D200 setup, Orca team panel navigation, approval-key diagnostics, coordinator dictation, and LCD profile design on macOS. D200 두 번째 줄 빈칸, 패널 포커스, 시계 표시를 진단할 때 사용한다.
metadata:
  author: kaura24
  tags: hardware, macos, ulanzi, orca
---

# Ulanzi D200 · Orca 개발팀

## Purpose

Orca의 현재 팀을 D200의 고정된 열에 연결한다. 왼쪽부터 Codex, Claude, DeepSeek(OpenCode), Hydrogen(Antigravity), MiMo 순서다. 윗줄은 패널 이동, 둘째 줄은 같은 열의 상태 표시와 확인, 하단은 HQ·Return·받아쓰기와 시계다.

## Prerequisites

설치 대상은 macOS, Ulanzi Studio가 인식한 D200, 실행 중인 로컬 Orca다. 작업 트리와 개발팀 탭, 현재 Run, 조율자 채팅을 특정한다. 설치 번들은 com.kbax.orca.deck.ulanziPlugin, 가져올 프리셋은 profiles/Orca-Team-D200.ulanziDeckProfile이다. 모의 테스트에는 Node 20 이상이 필요하다.

## Workflow

1. 활성 프로필과 기존 설치 경로를 확인한다. 설치를 요청받은 경우 Studio를 종료하고 ~/Library/Application Support/Ulanzi/UlanziDeck 아래 Config, ProfilesV2, 기존 플러그인을 백업한다.
2. 번들을 Studio의 Plugins 폴더에 복사한다. 새 설치라면 [설정 예제](com.kbax.orca.deck.ulanziPlugin/plugin/config.example.json)를 같은 디렉터리의 config.json으로 복사한다. 설치 사본에서 `worktree`, `teamTabId`, `runId`, `coordinatorHandle`을 실제 대상과 대조한다. 사용자 설정은 로컬에 보관한다.
3. D200 프리셋을 가져오고 팀 프로필을 선택한다. 새 플러그인 프로세스의 로그에서 중단 슬롯 0_1부터 4_1까지 각각 add와 setactive가 기록됐는지 확인한다.
4. 변경을 검증할 때는 모의 테스트를 먼저 실행한다. 실제 요청의 결정은 사용자가 내용을 확인하고 물리 키를 눌렀을 때 처리한다. 기기 연결 시험을 위해 대기 중인 권한 요청을 대신 승인하지 않는다.

## Examples

- **“Codex 아래 키를 눌러도 진행이 안 돼.”** 0_1의 run 이벤트, 해당 터미널 핸들, 현재 approvalId 또는 agentWait 시작 시각을 대조한다. 패널 포커스 성공과 Return 전송, 이후 작업 재개를 각각 확인한다. 이미 처리한 요청에 입력을 재전송하지 않는다.
- **“둘째 줄이 전부 빈칸이야.”** 새 프로세스가 실제로 열렸는지 확인하고 설치본의 `resources/confirm-keys/status-*.png` 일곱 파일을 검사한다. 글자는 RGB PNG 자체에 들어 있어야 한다. 파일을 고친 뒤에는 Studio를 재실행한다.
- **“시계는 바뀌었는데 원형 메뉴는 그대로야.”** 시계 바탕과 프로필 선택 아이콘의 경로를 구분한다. 좌표와 변경 방법은 [디자인 가이드](docs/design.md)에 있다.

## Validation

저장소 루트에서 다음 명령을 실행한다. 마지막 테스트는 로컬 WebSocket 연결을 사용한다.

```sh
node com.kbax.orca.deck.ulanziPlugin/test/runtime.smoke.cjs && node com.kbax.orca.deck.ulanziPlugin/test/dictation.smoke.cjs && node com.kbax.orca.deck.ulanziPlugin/test/protocol.smoke.cjs
```

## Troubleshooting

- 물음표 키는 설치한 액션 UUID와 프리셋 슬롯이 일치하는지 확인한다.
- 작업 상태가 오래된 값이면 현재 팀 탭과 작업 트리를 다시 대조한다. 이전 작업의 완료 알림만으로 현재 작업 상태를 정하지 않는다.
- 마이크가 반응하지 않으면 조율자 채팅과 받아쓰기 버튼이 보이는지, Orca에 macOS 마이크 권한이 있는지 확인한다.

## Limitations

Studio의 화면 전송 기록만으로 물리 LCD의 발광이나 가독성을 판정할 수 없다. 다른 모델의 키 수와 넓은 화면 동작은 별도 검증이 필요하다. 수동 확인 키의 Return은 현재 터미널에서 선택된 항목에 적용되므로 사용자가 선택 내용을 먼저 확인해야 한다.
