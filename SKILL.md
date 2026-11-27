---
name: ulanzi-orca-skill
description: Ulanzi D200을 macOS의 Orca 개발팀 키패드로 설치하거나 점검할 때 사용한다. 13키 패널 이동, 확인 요청, 조율자 받아쓰기, 하단 시계 및 프로필 선택을 지원한다.
---

현재 앱과 사용자 설정을 확인한 뒤 README.md의 설치 순서를 따른다. 장치의 열 순서는 Codex, Claude, DeepSeek(OpenCode), Hydrogen(Antigravity), MiMo이다. 원래 프로필은 보존하고 전용 프리셋을 가져온다.

로컬 Orca CLI로 작업 트리, 팀 탭, Run, 조율자 채팅을 확인하고 설치 사본의 plugin/config.json에만 기록한다. 사용자가 선택한 팀을 기준으로 바인딩한다. Studio 재시작 뒤 활성 프로필과 키별 add/setactive 이벤트를 확인한다.

두 번째 줄 입력을 진단할 때는 물리 슬롯, Studio run 이벤트, Orca의 현재 요청 또는 agentWait, 최종 처리 기록을 시간순으로 대조한다. 정상 승인 여부는 실제 요청 해제 또는 작업 재개까지 확인한다. 테스트는 동봉된 모의 환경에서 수행한다. 실제 결정은 사용자가 표시된 요청을 보고 물리 키를 눌렀을 때 처리한다.

표시 문제는 docs/design.md를 따른다. 상태 글자는 PNG 자체에 그린다. 화면 출력 명령 성공과 물리 LCD 표시는 각각 확인한다.
