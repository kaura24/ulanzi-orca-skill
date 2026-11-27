# D200 화면 디자인

## 에이전트 키

각 키는 144×144 PNG 한 장을 표시합니다. 첫 줄 그림은 플러그인의 `resources/agent-keys/<agent>-<state>.png`에 있습니다. Codex는 OpenAI Codex, Claude는 Anthropic, DeepSeek는 고래 마크, Hydrogen은 Google Antigravity, MiMo는 Xiaomi MiMo 마크를 사용합니다. 교체할 때 같은 에이전트의 각 프레임에서 로고 중심과 크기를 맞춥니다. 확인 필요 점멸은 `approval-on`과 `approval-off` 두 그림을 번갈아 전송하며 기본 간격은 500ms입니다. 두 프레임을 작은 크기로 나란히 비교해 밝기가 변해도 로고 위치가 움직이지 않는지 확인합니다.

둘째 줄은 배경과 한글을 합친 불투명 RGB PNG입니다. 파일은 `resources/confirm-keys/status-{idle,working,done,offline,unknown,needs-input,approval}.png`입니다. 실물에서 투명 PNG 위에 Studio의 별도 텍스트를 얹는 방식은 빈칸으로 보였습니다. 현재 그림처럼 짧은 문구를 가운데에 배치하고, 긴 상태는 두 줄로 나눕니다. 기본 키는 어두운 배경에 밝은 글자, 확인 키는 노란 배경에 어두운 글자를 씁니다. 상태 이름을 추가하면 `plugin/renderer.js`의 매핑과 상태 PNG, 테스트를 함께 변경합니다.

HQ·Return·마이크의 기본 그림은 프로필 페이지의 Images에 있고, 플러그인 제어 키가 활성화되면 renderer의 control-keys 경로에서 그림을 보냅니다. Return 슬롯은 Studio 시스템 단축키라서 프로필 쪽 그림을 수정합니다. 기능을 바꿀 때는 슬롯 좌표와 액션 UUID를 확인합니다. 예를 들어 기존 refresh UUID가 현재 마이크에 연결되어 있습니다.

## 넓은 디스플레이와 원형 메뉴

하단 오른쪽은 3_2에서 시작해 두 칸을 차지하는 458×196 화면입니다. 클릭 영역과 시계 그림을 따로 편집합니다.

1. 시계 바탕에 Orca 앱 아이콘과 ‘오르카 개발팀’을 배치하고 시간·날짜 영역을 비워 둡니다. 앱의 브랜드 아이콘은 설치된 Orca.app의 Info.plist가 지정하는 ICNS에서 가져왔습니다. 배포본 미리보기는 clock.png입니다.
2. 바탕을 정확히 458×196 RGB로 만들고 위에서 아래로, 각 행은 왼쪽에서 오른쪽으로 RGB 바이트를 저장합니다. 269,304바이트를 zlib 압축한 결과가 `resources/wide-status/base.rgb.z`입니다. 예를 들어 Pillow에서 `zlib.compress(Image.open("base.png").convert("RGB").tobytes())`를 씁니다. 같은 크기의 정적 대기 그림은 `unavailable.png`입니다.
3. `plugin/wide-status.cjs`의 frame(time,date)이 숫자 마스크를 배경에 합성합니다. 시각은 Asia/Seoul의 HH:MM, 날짜는 YYYY-MM-DD입니다. 샘플 렌더는 플러그인 폴더에서 아래처럼 만듭니다.

   ```sh
   node -e 'const fs=require("node:fs");const {frame}=require("./plugin/wide-status.cjs");fs.writeFileSync("clock-preview.png",frame("23:59","2026-12-31"))'
   ```

4. 동적 시계는 `com.kbax.orca.deck.statuswide`를 3_2에 배치합니다. Studio가 이 컨텍스트를 활성화하면 플러그인이 시계 PNG를 전송합니다. 기본 내장 smallwindow의 배경 이미지 방식은 정적 그림을 시험하는 데 쓸 수 있습니다. 분 변경, 자정의 날짜 전환, 프로필을 떠났다가 돌아왔을 때 첫 프레임을 따로 확인합니다.
5. 넓은 화면을 터치할 때 나타나는 **원형 메뉴는 Studio가 관리하는 키셋 선택기**입니다. 메뉴에서 보이는 팀 그림은 각 프로필 최상위 manifest.json의 Icon 파일입니다. 시계 이미지를 바꿔도 선택기 그림은 그대로입니다. 작은 원형 슬롯에서 구별되도록 팀 이름을 짧게 넣고 밝은 로고와 어두운 바탕을 사용합니다.

## 프리셋 파일을 수정할 때

배포 프리셋은 `#Version: 2`와 줄바꿈 뒤에 ZIP 데이터가 이어지는 형식입니다. 수정은 복사본에서 진행합니다. 그룹 manifest의 Pages.Current와 페이지 디렉터리 이름을 맞추고, 각 액션 ViewParam의 IconRel이 실제 Images 파일을 가리키는지 확인합니다. 새 프로필로 배포할 때는 그룹·페이지·각 ActionID에 새 UUID를 지정하고, 플러그인 액션 UUID는 설치된 manifest와 일치시킵니다. 기존 사용자 프로필과 USB 장치의 일련번호를 공개 프리셋에 넣지 않습니다. 새 프리셋을 가져온 뒤 Studio 미리보기와 실물 양쪽에서 글자 크기, 원형 메뉴 식별성, 하단 여백을 확인합니다.
