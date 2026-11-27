# Ulanzi Orca Skill

[English](README.en.md) · [한국어](README.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

Ulanzi D200을 Orca 개발팀의 물리 콘솔로 쓰는 macOS용 Codex 스킬입니다. 누를 수 있는 키 13개로 에이전트 패널을 열고, 확인 요청에 응답하고, 조율자에게 받아쓰기를 시작할 수 있습니다. 오른쪽 아래 넓은 LCD에는 팀 이름과 서울 시각·날짜가 표시됩니다.

![D200 키패드 전체 배치. 위에는 다섯 에이전트, 가운데에는 상태와 승인 키, 아래에는 HQ·Return·마이크와 시계 LCD가 있습니다.](docs/d200-panel.png)

*배포 프리셋의 키 이미지로 구성한 예시입니다. 노란색 열은 Claude에 승인 요청이 들어온 상태입니다.*

## 버튼별 기능

좌표는 왼쪽 위가 `0_0`이고 오른쪽, 아래쪽으로 증가합니다. 같은 열의 위아래 키는 같은 에이전트를 담당합니다.

| 위치 | 키 | 눌렀을 때 |
| --- | --- | --- |
| 1행 1열 · 0_0 | Codex | 개발팀 Codex 터미널로 이동합니다. |
| 1행 2열 · 1_0 | Claude | Claude Code 리뷰 패널로 이동합니다. |
| 1행 3열 · 2_0 | DeepSeek | OpenCode에서 실행 중인 DeepSeek 패널로 이동합니다. |
| 1행 4열 · 3_0 | Hydrogen | Antigravity 패널로 이동합니다. |
| 1행 5열 · 4_0 | MiMo | MiMo Code 패널로 이동합니다. |
| 2행 1열 · 0_1 | Codex 확인 | Codex 상태를 표시하고, 누르면 현재 Codex 요청 한 건을 처리합니다. |
| 2행 2열 · 1_1 | Claude 확인 | Claude 상태를 표시하고, 누르면 현재 Claude 요청 한 건을 처리합니다. |
| 2행 3열 · 2_1 | DeepSeek 확인 | DeepSeek 상태를 표시하고, 누르면 현재 OpenCode 요청 한 건을 처리합니다. |
| 2행 4열 · 3_1 | Hydrogen 확인 | Hydrogen 상태를 표시하고, 누르면 현재 Antigravity 요청 한 건을 처리합니다. |
| 2행 5열 · 4_1 | MiMo 확인 | MiMo 상태를 표시하고, 누르면 현재 MiMo 요청 한 건을 처리합니다. |
| 3행 1열 · 0_2 | HQ | 조율자 채팅을 찾아 앞으로 가져옵니다. |
| 3행 2열 · 1_2 | Return | Studio의 기본 단축키로 현재 포커스된 앱에 Return을 보냅니다. |
| 3행 3열 · 2_2 | 마이크 | 조율자 채팅을 열고 받아쓰기를 시작하거나 중지합니다. 입력한 메시지는 사용자가 전송합니다. |
| 3행 오른쪽 · 3_2 | 넓은 상태 화면 | 공식 Orca 앱 아이콘, ‘오르카 개발팀’, 서울 시각과 날짜를 표시합니다. 터치하면 D200의 원형 키셋 선택 메뉴가 열립니다. |

첫 줄은 확인이 필요한 에이전트를 노란 점멸로 알립니다. 둘째 줄의 평상시 표시는 대기, 작업 중, 완료, 연결 끊김, 상태 미확인이며 이때 누르면 아무 동작도 하지 않습니다. ‘승인 요청’은 화면에 표시한 Orca 요청 ID를 다시 확인해 한 건 승인합니다. ‘확인 필요’는 해당 터미널에 포커스를 맞추고 같은 요청이 남아 있으면 현재 선택 항목에 Return을 한 번 보냅니다. 선택된 항목이 거부라면 거부가 적용됩니다. 키는 세션 전체 허용 항목을 자동 선택하지 않습니다.

## 설치

검증 환경은 Intel Mac, Ulanzi Studio 3.4.16, Orca 1.4.268, D200입니다. Studio가 USB 장치를 관리하며 플러그인은 Studio WebSocket과 로컬 Orca CLI로 동작합니다.

1. D200을 USB로 연결하고 Ulanzi에서 Mac 아키텍처에 맞는 Studio 설치 패키지를 받아 설치합니다. Studio를 열어 D200이 장치 목록에 표시되는지 확인합니다. Orca에서 개발팀 탭과 다섯 에이전트 패널, 조율자 채팅과 Run을 준비합니다.
2. 아래 명령으로 스킬을 설치합니다. 새 Codex 세션에서 `$ulanzi-orca-skill`로 호출할 수 있습니다.

   ```sh
   mkdir -p ~/.codex/skills
   git clone https://github.com/kaura24/ulanzi-orca-skill.git ~/.codex/skills/ulanzi-orca-skill
   cd ~/.codex/skills/ulanzi-orca-skill
   ```

3. Studio를 완전히 종료합니다. 기존 사용자 설정을 백업하고 플러그인을 복사합니다. 아래 명령은 이 저장소 루트에서 실행합니다.

   ```sh
   studio="$HOME/Library/Application Support/Ulanzi/UlanziDeck"
   bundle=com.kbax.orca.deck.ulanziPlugin
   backup=$(mktemp -d "$HOME/Ulanzi-backup.XXXXXX")
   for item in Config ProfilesV2 "Plugins/$bundle"; do
     if [ -e "$studio/$item" ]; then
       mkdir -p "$backup/$(dirname "$item")"
       ditto "$studio/$item" "$backup/$item"
     fi
   done
   mkdir -p "$studio/Plugins"
   ditto "$bundle" "$studio/Plugins/$bundle"
   cfg="$studio/Plugins/$bundle/plugin"
   [ -f "$cfg/config.json" ] || cp "$cfg/config.example.json" "$cfg/config.json"
   ```

4. 설치 사본의 `plugin/config.json`을 엽니다. `orcaPath`는 사용 중인 Orca 앱 번들의 `Contents/Resources/bin/orca` 절대 경로입니다. `worktree`에는 팀 작업 트리 경로를 입력합니다. 해당 Run에 연결된 조율자 세션에서 `orca orchestration run-current`로 `runId`를 확인하고, `orca terminal list --environment local --worktree <작업트리> --json`에서 다섯 패널이 공유하는 `tabId`를 찾아 `teamTabId`에 넣습니다. `coordinatorHandle`은 HQ와 마이크가 열 조율자 채팅의 Orca 세션 핸들입니다. `orca agent show <핸들> --environment local --json`으로 확인합니다. 팀 탭·Run·조율자 세션을 새로 만들면 이 값도 갱신합니다.
5. Studio를 다시 열고 설정의 프리셋 가져오기에서 `profiles/Orca-Team-D200.ulanziDeckProfile`을 선택합니다. D200의 활성 프로필로 **오르카 개발팀**을 선택합니다. 재연결 전에는 Studio에 선택된 프로필 이름을 확인합니다. 다른 기기에서의 최초 가져오기와 USB 재연결은 별도 실기 확인이 필요합니다.
6. 화면을 계속 켜 두려면 Studio의 **설정 → 장치 → 자동 대기 → 안 함**을 선택합니다. 마이크는 Orca의 받아쓰기와 macOS 마이크 권한이 필요하며, 조율자 채팅 창과 받아쓰기 버튼을 찾을 수 있어야 합니다.
7. 승인 모드 기본값 `auto`는 Orca의 조율자 승인 설정을 읽습니다. 공식 요청 ID로 승인하려면 Orca 설정에서 조율자에게 워커 권한 요청 승인을 허용합니다. 이 설정은 키패드와 조율자 양쪽에 적용됩니다.

## 동작 확인 및 복구

먼저 첫 줄 각 키를 눌러 해당 패널이 열리는지 확인합니다. 실제로 결정할 요청이 있을 때 두 번째 줄의 같은 열을 한 번 눌러 요청 해제와 작업 재개를 확인합니다. HQ와 마이크는 같은 조율자 채팅을 대상으로 합니다. 넓은 LCD에서는 시각이 다음 분으로 넘어가는지 확인합니다.

Node 20 이상에서 다음 모의 테스트를 실행할 수 있습니다. 프로토콜 테스트는 로컬 루프백 WebSocket을 사용합니다.

```sh
cd com.kbax.orca.deck.ulanziPlugin
node test/runtime.smoke.cjs && node test/dictation.smoke.cjs && node test/protocol.smoke.cjs
```

키가 물음표라면 플러그인의 설치 경로와 프리셋을 확인하고 Studio를 재시작합니다. 키를 눌러도 반응이 없으면 macOS 임시 디렉터리의 `kbax-deck-input-<PID>.json`에서 새 프로세스의 `add`, `setactive`, `run`과 해당 슬롯을 확인합니다. 입력은 들어오는데 패널이 다르면 설정의 팀 탭과 Run을 확인합니다. 둘째 줄이 빈칸이면 `resources/confirm-keys/status-*.png` 일곱 파일과 새 렌더러가 같은 설치본에 있는지 확인합니다. 복구하려면 기존 프로필을 선택하고 Studio를 종료한 뒤 백업에서 필요한 항목을 복원합니다.

키 그림, 시계, 원형 메뉴 아이콘을 바꾸는 절차는 [디자인 가이드](docs/design.md)에 있습니다.

## 평가 결과

NVIDIA SkillEvaluator 1.0.1의 정적 품질 점수는 79.5점에서 100점으로 올랐습니다. 승인 키는 대기 시작 시각이 잘못됐거나 대상 터미널로 이동했다는 응답이 불명확하면 Return을 보내지 않습니다. 이 조건은 런타임 회귀 테스트에 포함돼 있습니다.

Tier 1 정적 검사에서는 적용 대상 10개 중 9개가 통과했습니다. SkillSpector가 참조된 테스트 세 파일의 동적 동작을 완전히 분석할 수 없어 보안 검사가 실패했습니다. 실제 에이전트를 사용한 A/B 평가는 아직 수행하지 않았습니다.
