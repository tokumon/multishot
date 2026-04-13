# Gallery Viewer Design

Date: 2026-04-13
Status: Approved, ready for implementation planning

## 背景と問題

現状の「全てのタブ」キャプチャ（`target=all`）は、対象タブ数ぶんの viewer を個別の new tab として開く（`background/service-worker.js:579-581`）。ユーザーの主ユースケース（競合サイトを一気にキャプチャ、自サイトの全ページを保存）を踏まえると、20タブで20個の viewer が開くのは明確な摩擦になる。

## ゴール

- 複数タブのキャプチャ結果を1つの viewer タブでまとめて閲覧できる
- 結果を ZIP で一括ダウンロードできる（競合調査・自サイト棚卸しの両用途をカバー）
- キャプチャ進行中もサイドバーに全体ボリュームが見える（待ち時間の不安軽減）
- 個別タブが失敗しても、そのタブだけ再試行できる
- 単一タブキャプチャでもコードパスが分岐しない（保守性）
- 2回目以降のキャプチャで、1回目の viewer が生き残る

## ノンゴール

- 画像の永続化（IndexedDB、ストレージ再利用）
- service worker 休止後のセッション復元
- セッション一覧ページ
- ZIP フォーマットのユーザー選択
- 部分選択 ZIP（成功ぶん全て固定）
- 複数 viewer タブ間での状態共有

## ユーザーフロー

1. ユーザーが capture を実行（popup or `Cmd+Shift+S`）
2. background が `sessionId` を発行し、対象タブ一覧を確定、`captureSessions[sessionId]` を初期化（全タブ `status: 'pending'`）
3. 即 viewer を開く（`viewer/viewer.html#<sessionId>`）
4. viewer はサイドバーに全タブぶんのスケルトン行を並べて描画
5. background が順にタブキャプチャ → 成功／失敗のたび viewer に push 更新
6. viewer 側でサムネ置換 or エラー表示＋再試行ボタン
7. 全件終了後、ヘッダーの「ZIP DL」ボタンが有効化

単一タブ時（`target=current`）も同じフロー。タブ一覧が1件のセッションになり、サイドバーは自動で折りたたむ。

## データ構造

### `captureSessions` (in-memory, background)

```js
captureSessions = {
  [sessionId]: {
    createdAt: '2026-04-13T...',
    status: 'capturing' | 'done',   // 全タブ完了したら done
    tabs: [
      {
        tabIndex: 0,              // session内の順序
        tabId: 123,               // Chrome tabId（再試行用、閉じられてたら失敗）
        url: 'https://...',
        title: 'ページタイトル',
        favicon: '...',           // tab.favIconUrl
        status: 'pending' | 'capturing' | 'done' | 'error',
        captureId: 'abc',         // 成功時: captureStore[captureId] を指す
        error: '...'              // 失敗時のメッセージ
      }
    ],
    meta: { enabledDevices: [...], fullPage: true|false }
  }
}
```

### 既存 `captureStore` との関係

- 既存の `captureStore[captureId]` はそのまま残す（単一キャプチャの内部単位として継続利用）
- `captureSessions` は各 `captureStore` エントリへの索引として機能する
- viewer は今後 `#sessionId` で開き、必要に応じて配下の `captureStore[captureId]` を引く
- 単一タブキャプチャも必ず1件の session として扱う（コードパス統一）

### ライフサイクル

- **生成**: capture 開始時
- **更新**: 各タブ完了時 / 再試行時
- **削除**: 該当 viewer タブが閉じられたら `chrome.tabs.onRemoved` リスナで `captureSessions[sessionId]` と配下の `captureStore[captureId]` をまとめて削除

## viewer UI

### レイアウト

```
┌──────────────────────────────────────────────────┐
│ Header: [タイトル/日時]  [N件中M件完了] [ZIP DL]  │
├──────────┬───────────────────────────────────────┤
│ Sidebar  │ Main (現在選択中のタブのキャプチャ群)  │
│          │                                        │
│ [🖼 thumb]│  ┌───────┐ ┌───────┐ ┌───────┐       │
│  Tab 1   │  │Desktop│ │Tablet │ │Mobile │       │
│          │  └───────┘ └───────┘ └───────┘       │
│ [⏳ ...]  │                                        │
│  Tab 2   │  各キャプチャに DL ボタン（既存機能）  │
│          │                                        │
│ [❌ err] │                                        │
│  Tab 3   │                                        │
│  [再試行]│                                        │
└──────────┴───────────────────────────────────────┘
```

### サイドバー各行

- 左: 代表デバイスのサムネ（`<img>` を縮小）
  - `status === 'pending'` / `'capturing'`: スケルトン or スピナー
  - `status === 'error'`: エラーアイコン
  - `status === 'done'`: 代表デバイスを以下の優先順で選ぶ
    1. 名前が `Desktop` のデバイスが有効ならそれ（デフォルト構成で最も一般的）
    2. それ以外は有効デバイスの先頭
  - ユーザーがカスタムデバイスしか設定していない場合も必ずサムネが出るように、フォールバックは `session.meta.enabledDevices[0]` 固定で決める
- favicon + ページタイトル（URL は補助的に省略表示）
- `status === 'error'` の行には「再試行」ボタン
- クリックで Main ペインに該当タブの全デバイスキャプチャを表示

### Header

- タイトル: 「MultiShot - N件キャプチャ」形式
- 進捗インジケータ: 「3/20 完了」（capturing 中のみ表示）
- ZIP DL ボタン: 全件完了 かつ 成功 ≥ 1 まで disabled

### Main ペイン

- 既存 viewer のキャプチャ表示（デバイス別プレビュー + 個別 DL）をそのまま再利用
- 選択中タブが `error` の場合はエラーメッセージと再試行ボタンを表示

### 単一タブ時の折りたたみ

- `session.tabs.length === 1` のときサイドバーを CSS で非表示にし、Main ペインがほぼ全幅
- レイアウト的に現行 viewer に近い見た目になる

## メッセージング（background ↔ viewer）

### viewer → background

```js
{type: 'sessionInit', sessionId}         // 初期状態をまとめて取得
{type: 'retryTab', sessionId, tabIndex}  // 指定タブの再試行
```

### background → viewer（broadcast）

```js
{type: 'sessionUpdate', sessionId, tabIndex, patch: {status, captureId?, error?}}
```

- viewer は `chrome.runtime.onMessage` で購読し、自分の `sessionId` と一致するメッセージのみ反映
- 初期化時は `sessionInit` で現在の全状態をまとめて取得（遅延オープン耐性）

## 再試行フロー

1. viewer から `{retryTab, sessionId, tabIndex}` 送信
2. background が該当タブの `status` を `capturing` に戻して `sessionUpdate` ブロードキャスト
3. `chrome.tabs.get(tabId)` で存在確認
   - 存在しない: `status: 'error'`, `error: 'タブが閉じられています'` で即完了
   - 存在する: アクティブ化 → `captureAllDevices()` → 結果で sessionUpdate
4. 既存 `captureState`（グローバル進行管理）は触らない（複数セッション並列対応の布石）

## ZIP ビルド

- 実行場所: viewer 側（`lib/jszip.min.js` を同梱、~100KB）
- ファイル構造:
  ```
  multishot-YYYYMMDD-HHmm/
    example.com/
      ホームページ__Desktop.png
      ホームページ__Mobile.png
    another.com/
      商品一覧__Desktop.png
  ```
- `safeTitle`: スラッシュ・制御文字など除去、全角OK、64文字でカット
- 同一 `<domain>/<safeTitle>` 衝突時は末尾連番（`__2`, `__3`...）
- 失敗タブは含めない。全件失敗時は ZIP DL ボタンが有効化されない

## エラーハンドリング

| シナリオ | 挙動 |
|---|---|
| `chrome://` / `chromewebstore` など除外URL | 最初のフィルタで除外、セッションに含めない（現行通り） |
| タブが閉じられていた | `error: 'タブが閉じられています'` |
| debugger attach 失敗（DevTools 開いている等） | 既存のエラーメッセージを流用 |
| その他例外 | `String(e)` を短縮して `error` に格納 |
| 全件失敗 | ヘッダー「ZIP DL」は disabled のまま（空 ZIP 防止） |
| キャプチャ中に viewer タブが閉じられた | `onRemoved` で session 削除、in-flight は try/catch で吸収 |
| SW 休止後の再試行 | `sessionInit` が null を返す → viewer で「セッションが失効しました」表示（割り切り） |
| 2回目キャプチャ中に1回目 viewer で再試行 | 別セッションなので競合なし |

## 既存コードへの影響

| ファイル | 変更内容 |
|---|---|
| `background/service-worker.js` | `captureMultipleTabs` リファクタ、session 管理、`onRemoved` リスナ、message handler 拡張 |
| `viewer/viewer.html` | サイドバー構造追加 |
| `viewer/viewer.js` | live update、retry、ZIP DL、session 初期化ロジック |
| `viewer/viewer.css` | サイドバーレイアウト、単一タブ時の折りたたみ |
| `lib/jszip.min.js` | 新規追加 |
| `manifest.json` | 変更不要（既存 permissions で十分） |
| `popup/` | 変更不要 |

## テスト観点（手動）

- 単一タブで正常系（サイドバー折りたたみ確認）
- 全タブで正常系（進捗・スクロール・ZIP DL）
- 20タブ規模での負荷
- 3タブ中1タブをわざと失敗させて再試行
- キャプチャ中に対象タブを閉じる
- キャプチャ中に viewer タブを閉じる
- SW 休止後に viewer で操作
- 2連続キャプチャ → 両 viewer が生き残り、それぞれ独立動作
- 同一ドメイン・同一タイトルの ZIP 衝突時の連番
- 全件失敗時の ZIP ボタン disabled

## 決定事項サマリ

| 質問 | 決定 |
|---|---|
| 単一タブ時の viewer | 統一（同じギャラリー viewer を使い、1件時はサイドバー折りたたみ） |
| viewer オープンのタイミング | 即オープン + スケルトン → 実画像置換 |
| サイドバーの各行 | Desktop サムネ + favicon + タイトル |
| 失敗タブの扱い | 失敗状態表示 + 個別再試行ボタン |
| ZIP ファイル構造 | ドメイン別フォルダ + ページタイトル（`<domain>/<safeTitle>__<device>.png`） |
| セッション永続化 | `chrome.tabs.onRemoved` で削除のみ（SW休止は割り切り） |
