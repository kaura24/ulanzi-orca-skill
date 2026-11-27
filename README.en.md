# Ulanzi Orca Skill

[English](README.en.md) · [한국어](README.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

Turn a Ulanzi D200 into a macOS console for your Orca team. Its 13 keys open agent panels, respond to pending requests, and toggle dictation in the coordinator chat. The wide LCD shows the team name, Seoul time, and date. The supplied preset uses Korean labels.

![D200 layout with five agent columns, confirmation keys, three controls, and a clock](docs/d200-panel.png)

*Example using the preset artwork. The yellow Claude column shows a pending approval.*

## Key map

Coordinates start at the top left and count right, then down. The two keys in each column belong to the same agent.

| Panel key | Confirmation key | Target |
| --- | --- | --- |
| `0_0` | `0_1` | Codex terminal |
| `1_0` | `1_1` | Claude Code review panel |
| `2_0` | `2_1` | DeepSeek in OpenCode |
| `3_0` | `3_1` | Hydrogen in Antigravity |
| `4_0` | `4_1` | MiMo Code |

Press a top-row key to focus its panel. It flashes yellow when the agent needs attention. The key below shows idle, working, done, disconnected, or unknown. Pressing it in those states has no effect.

- **승인 요청 (approval request)** rechecks the displayed Orca request ID and approves that one request.
- **확인 필요 (manual confirmation)** focuses the terminal, checks that the same prompt is still waiting, and sends Return once. Check the highlighted option first. If it is Deny, Return selects Deny. The key does not select a session-wide permission for you.

| Bottom slot | Function |
| --- | --- |
| `0_2` HQ | Bring the coordinator chat to the front. |
| `1_2` Return | Send Return to the currently focused app using Studio’s system hotkey. |
| `2_2` Microphone | Start or stop dictation in the coordinator chat. You choose when to send the message. |
| `3_2` Wide LCD | Show the Orca icon, **오르카 개발팀** (Orca development team), Seoul time, and date. Touch the display to open Studio’s radial profile selector. |

## Installation

Tested on an Intel Mac with D200 hardware, Ulanzi Studio 3.4.16, and Orca 1.4.268. Studio manages USB. The plugin communicates over Studio’s WebSocket and the local Orca CLI.

1. Connect the D200 by USB, install the Studio package for your Mac architecture, and confirm the device appears in Studio. In Orca, prepare the team tab, five agent panels, coordinator chat, and Run.
2. Install the skill. Invoke it as `$ulanzi-orca-skill` in a new Codex session.

   ```sh
   mkdir -p ~/.codex/skills
   git clone https://github.com/kaura24/ulanzi-orca-skill.git ~/.codex/skills/ulanzi-orca-skill
   cd ~/.codex/skills/ulanzi-orca-skill
   ```

3. Quit Studio completely. From the repository root, back up your configuration and profiles, copy the plugin, and create its local configuration.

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

4. Open the installed `plugin/config.json`. Set `orcaPath` to the absolute path of `Contents/Resources/bin/orca` inside your Orca app, and `worktree` to the team worktree. In the coordinator session attached to the Run, use `orca orchestration run-current` to find `runId`. Run `orca terminal list --environment local --worktree <worktree> --json` and copy the five panels’ shared `tabId` into `teamTabId`. Set `coordinatorHandle` to the coordinator chat handle and verify it with `orca agent show <handle> --environment local --json`. Update these values when the team tab, Run, or coordinator session changes.
5. Reopen Studio and import `profiles/Orca-Team-D200.ulanziDeckProfile` from its preset settings. Select **오르카 개발팀** as the active D200 profile. Check the active profile when reconnecting. Initial import on another device and USB reconnection still need hardware verification.
6. For continuous illumination, select **Settings → Device → Auto Standby → Never**. Dictation requires macOS microphone permission and an accessible dictation button in the Orca coordinator chat.
7. The default approval mode, `auto`, follows Orca’s coordinator approval setting. To approve a request by its official ID, enable coordinator approval of worker permission prompts in Orca. This applies to both the keypad and the coordinator.

## Verification and recovery

Press each panel key and check the focused terminal. When there is a real request you intend to answer, press its confirmation key once and check that the prompt clears and work resumes. HQ and the microphone should lead to the same chat. Watch the wide clock advance to the next minute.

Run these smoke tests with Node 20 or later. The protocol test uses a loopback WebSocket.

```sh
cd com.kbax.orca.deck.ulanziPlugin
node test/runtime.smoke.cjs && node test/dictation.smoke.cjs && node test/protocol.smoke.cjs
```

If a key shows a question mark, check the plugin path and preset, then restart Studio. For an unresponsive key, find the new process’s `kbax-deck-input-<PID>.json` in the macOS temporary directory. Check the slot’s `add`, `setactive`, and `run` events. If the wrong panel opens, check the configured tab and Run. For a blank second row, verify that the installed renderer and all seven `resources/confirm-keys/status-*.png` files are present together. To roll back, select the previous profile, quit Studio, and restore the required items from backup.

See the [design guide (Korean)](docs/design.md) for key artwork, the clock, and radial menu icons.

## Evaluation

NVIDIA SkillEvaluator 1.0.1 static quality improved from 79.5 to 100. Runtime regression tests verify that an invalid wait timestamp or ambiguous terminal focus prevents Return. Nine of ten applicable Tier 1 checks passed. The security check failed because SkillSpector could not fully analyze dynamic behavior in three referenced tests. Live-agent A/B evaluation remains untested.
