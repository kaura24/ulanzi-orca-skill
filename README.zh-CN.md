# Ulanzi Orca Skill

[English](README.en.md) · [한국어](README.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

这是一款适用于 macOS 的 Codex 技能，可将 Ulanzi D200 用作 Orca 开发团队的控制台。用 13 个按键即可打开智能体面板、处理确认请求，或在协调者聊天中开启听写。右下方的宽屏显示团队名称、首尔时间和日期。随附预设的按键文字为韩语。

![D200 键盘全貌：上排为五个智能体，中排为状态和确认键，下排为控制键与时钟](docs/d200-panel.png)

*图中使用随附预设的图标。Claude 所在列呈黄色，表示有待批准的请求。*

## 按键功能

坐标格式为“列_行”，从左上角开始，向右和向下递增。每一列的上、中两个按键对应同一智能体。

| 上排：打开面板 | 中排：查看状态和确认请求 | 目标 |
| --- | --- | --- |
| `0_0` | `0_1` | Codex 终端 |
| `1_0` | `1_1` | Claude Code 审查面板 |
| `2_0` | `2_1` | OpenCode 中运行的 DeepSeek |
| `3_0` | `3_1` | Antigravity 中的 Hydrogen |
| `4_0` | `4_1` | MiMo Code |

按上排键可切换到对应的面板。需要处理请求时，该键会闪黄光。中排平时显示空闲、工作中、已完成、已断开或状态未知；这些状态下按键不会发送输入。

- **승인 요청（批准请求）**：重新核对屏幕上显示的 Orca 请求 ID，只批准当前这一项。
- **확인 필요（需要手动确认）**：切换到对应终端，再次核对等待中的请求，然后向当前选项发送一次回车。如果当前选中的是“拒绝”，回车就会确认拒绝。按键不会自动选择“本次会话始终允许”。

| 底排位置 | 功能 |
| --- | --- |
| `0_2` HQ | 将协调者聊天切换到前台。 |
| `1_2` Return | 通过 Studio 的系统快捷键向当前获得焦点的应用发送回车。 |
| `2_2` 麦克风 | 开启或停止协调者聊天中的听写，由用户决定何时发送消息。 |
| `3_2` 宽屏 | 显示 Orca 图标、“오르카 개발팀”（Orca 开发团队）、首尔时间和日期。轻触可打开 Studio 的环形预设选择菜单。 |

## 安装

已验证的环境为 Intel Mac、Ulanzi Studio 3.4.16、Orca 1.4.268 和 D200。Studio 管理 USB 设备，插件通过 Studio WebSocket 和本机 Orca CLI 工作。

1. 通过 USB 连接 D200，安装与 Mac 架构匹配的 Studio，在设备列表中确认 D200 已被识别。在 Orca 中准备好团队标签页、五个智能体面板、协调者聊天和 Run。
2. 用以下命令安装技能。在新的 Codex 会话中输入 `$ulanzi-orca-skill` 即可调用。

   ```sh
   mkdir -p ~/.codex/skills
   git clone https://github.com/kaura24/ulanzi-orca-skill.git ~/.codex/skills/ulanzi-orca-skill
   cd ~/.codex/skills/ulanzi-orca-skill
   ```

3. 完全退出 Studio。在仓库根目录执行以下命令，备份现有配置和预设，然后复制插件并准备本机配置。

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

4. 打开安装目录中的 `plugin/config.json`。将 `orcaPath` 设为 Orca 应用包中 `Contents/Resources/bin/orca` 的绝对路径，将 `worktree` 设为团队工作树的路径。在已连接该 Run 的协调者会话中运行 `orca orchestration run-current`，取得 `runId`。运行 `orca terminal list --environment local --worktree <worktree> --json`，把五个面板共有的 `tabId` 填入 `teamTabId`。将 `coordinatorHandle` 设为协调者聊天的句柄，并通过 `orca agent show <handle> --environment local --json` 核对。重新创建团队标签页、Run 或协调者会话后，请更新相应配置。
5. 重新打开 Studio，从预设设置中导入 `profiles/Orca-Team-D200.ulanziDeckProfile`，然后将 **오르카 개발팀** 选为 D200 当前使用的预设。重新连接时请确认所选名称。在另一台设备上首次导入以及 USB 重连后的表现仍需实机验证。
6. 如需常亮，请选择 **Settings → Device → Auto Standby → Never**。听写需要 macOS 麦克风权限，还需确保能够访问 Orca 协调者聊天中的听写按钮。
7. 默认批准模式 `auto` 遵循 Orca 的协调者批准设置。如需通过正式请求 ID 批准操作，请在 Orca 中允许协调者批准工作智能体的权限请求。此设置同时适用于键盘和协调者。

## 验证与恢复

依次按下上排按键，检查是否切换到正确面板。遇到确实需要处理的请求时，按一下同列中排键，检查请求是否关闭、任务是否继续。HQ 和麦克风应指向同一协调者聊天。观察宽屏时钟是否正常跳到下一分钟。

以下模拟测试需要 Node 20 或更高版本。协议测试使用本机回环 WebSocket。

```sh
cd com.kbax.orca.deck.ulanziPlugin
node test/runtime.smoke.cjs && node test/dictation.smoke.cjs && node test/protocol.smoke.cjs
```

按键显示问号时，检查插件安装路径和所选预设，再重启 Studio。如果按键没有反应，在 macOS 临时目录中找到新进程的 `kbax-deck-input-<PID>.json`，检查对应槽位的 `add`、`setactive` 和 `run` 事件。如果打开了错误面板，核对团队标签页与 Run。中排空白时，确认新版渲染器与全部七个 `resources/confirm-keys/status-*.png` 文件位于同一安装目录。需要恢复时，先选回原预设，退出 Studio，再从备份中恢复所需项目。

有关按键图案、时钟和环形菜单图标的修改方法，请参阅[设计指南（韩语）](docs/design.md)。

## 评估结果

NVIDIA SkillEvaluator 1.0.1 静态质量评分从 79.5 提升到 100。回归测试验证了两种情况下都不会发送回车：等待开始时间无效，以及无法确认目标终端已获得焦点。Tier 1 的 10 项适用检查中有 9 项通过。由于 SkillSpector 无法完整分析三个被引用测试文件的动态行为，安全检查未通过。尚未进行真实智能体 A/B 评估。
