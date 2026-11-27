# Ulanzi Orca Skill

[English](README.en.md) · [한국어](README.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md)

Ulanzi D200 を Orca 開発チームの操作卓として使うための、macOS 向け Codex スキルです。13 個のキーで担当エージェントのパネルを開き、確認要求に応答し、コーディネーターのチャットで音声入力を開始できます。右下のワイド液晶にはチーム名とソウルの日時を表示します。付属プリセットの表示言語は韓国語です。

![D200 の全体配置。上段にエージェント、中段に確認キー、下段に操作キーと時計](docs/d200-panel.png)

*付属プリセットを使った表示例です。黄色の列は Claude が承認を待っている状態です。*

## キーの配置と機能

座標は左上を原点とする「列_行」です。同じ列の上段と中段が一組になっています。

| 上段：パネルを開く | 中段：状態表示・確認 | 対象 |
| --- | --- | --- |
| `0_0` | `0_1` | Codex のターミナル |
| `1_0` | `1_1` | Claude Code のレビューパネル |
| `2_0` | `2_1` | OpenCode 上の DeepSeek |
| `3_0` | `3_1` | Antigravity の Hydrogen |
| `4_0` | `4_1` | MiMo Code |

上段のキーを押すと、そのエージェントにフォーカスが移ります。確認が必要な列は黄色く点滅します。中段は通常、待機・作業中・完了・切断・状態不明のいずれかを表示し、この状態で押しても入力は送信されません。

- **승인 요청（承認要求）**：表示中の Orca の要求 ID を再確認し、その 1 件を承認します。
- **확인 필요（手動確認）**：対象ターミナルに移動し、同じ要求が残っていれば Return を 1 回送信します。現在の選択肢が「拒否」なら拒否が確定します。セッション全体の許可を自動で選択する機能はありません。

| 下段の位置 | 操作 |
| --- | --- |
| `0_2` HQ | コーディネーターのチャットを前面に表示します。 |
| `1_2` Return | Studio の標準ショートカットで、現在フォーカスのあるアプリに Return を送ります。 |
| `2_2` マイク | コーディネーターのチャットで音声入力を開始・停止します。メッセージの送信は手動です。 |
| `3_2` ワイド液晶 | Orca アイコン、「오르카 개발팀」（Orca 開発チーム）、ソウルの時刻と日付を表示します。タッチするとプロファイル選択用の円形メニューが開きます。 |

## インストール

検証環境は Intel Mac、Ulanzi Studio 3.4.16、Orca 1.4.268、D200 です。USB 接続は Studio が管理し、プラグインは Studio の WebSocket とローカルの Orca CLI を利用します。

1. D200 を USB で接続し、Mac のアーキテクチャに合う Studio をインストールします。Studio のデバイス一覧を確認し、Orca にチームタブ、5 つのエージェントパネル、コーディネーターのチャット、Run を用意します。
2. 以下でスキルをインストールします。新しい Codex セッションから `$ulanzi-orca-skill` で呼び出せます。

   ```sh
   mkdir -p ~/.codex/skills
   git clone https://github.com/kaura24/ulanzi-orca-skill.git ~/.codex/skills/ulanzi-orca-skill
   cd ~/.codex/skills/ulanzi-orca-skill
   ```

3. Studio を完全に終了します。リポジトリのルートで以下を実行し、設定とプロファイルをバックアップしてプラグインを配置します。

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

4. インストール先の `plugin/config.json` を開きます。`orcaPath` には Orca アプリ内の `Contents/Resources/bin/orca` の絶対パス、`worktree` にはチームの作業ツリーを指定します。Run に接続したコーディネーターのセッションで `orca orchestration run-current` を実行し、`runId` を確認します。`orca terminal list --environment local --worktree <worktree> --json` で 5 パネル共通の `tabId` を取得して `teamTabId` に設定します。`coordinatorHandle` はチャットのハンドルです。`orca agent show <handle> --environment local --json` で確認できます。チームタブ、Run、セッションを作り直した場合は設定を更新してください。
5. Studio を起動し、プリセット設定から `profiles/Orca-Team-D200.ulanziDeckProfile` をインポートします。D200 の使用プロファイルに **오르카 개발팀** を選びます。再接続時も選択中の名前を確認してください。別の端末での初回インポートと USB 再接続は実機検証が必要です。
6. 常時点灯させるには **Settings → Device → Auto Standby → Never** を選びます。音声入力には macOS のマイク使用許可が必要です。Orca のチャット画面で音声入力ボタンを操作できることも確認します。
7. 承認モードの初期値 `auto` は Orca のコーディネーター承認設定に従います。要求 ID による承認を使う場合は、Orca でコーディネーターによるワーカーの権限要求の承認を許可します。設定はキー操作とコーディネーターの両方に適用されます。

## 動作確認と復旧

上段の各キーで対応するパネルが開くことを確認します。実際に回答したい要求があるときは、その列の中段キーを 1 回押し、要求が閉じて作業が再開することを確認します。HQ とマイクの対象は同じチャットです。液晶の時計が次の分に進むことも確認します。

以下の模擬テストには Node 20 以降を使用します。プロトコルテストはローカルのループバック WebSocket を使います。

```sh
cd com.kbax.orca.deck.ulanziPlugin
node test/runtime.smoke.cjs && node test/dictation.smoke.cjs && node test/protocol.smoke.cjs
```

キーが「？」なら、インストール先とプリセットを確認し、Studio を再起動します。無反応の場合は macOS の一時ディレクトリにある新しいプロセスの `kbax-deck-input-<PID>.json` で、そのスロットの `add`、`setactive`、`run` を確認します。別のパネルが開く場合はタブと Run の設定を見直します。中段が空白なら、同じインストール先に新しいレンダラーと `resources/confirm-keys/status-*.png` の 7 ファイルがそろっているか確認します。復旧時は元のプロファイルを選び、Studio を終了してから必要な項目をバックアップから戻します。

キー画像、時計、円形メニューのアイコンの変更手順は[デザインガイド（韓国語）](docs/design.md)をご覧ください。

## 評価結果

NVIDIA SkillEvaluator 1.0.1 の静的品質スコアは 79.5 から 100 に改善しました。待機開始時刻が不正な場合やターミナルのフォーカスを確認できない場合に Return を送らないことを回帰テストで確認しています。Tier 1 は対象 10 項目中 9 項目が合格しました。参照されるテスト 3 ファイルの動的な動作を SkillSpector が完全に解析できず、セキュリティ検査は不合格でした。実エージェントでの A/B 評価は未実施です。
