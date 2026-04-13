# Chrome Web Store 提出用ドキュメント

このファイルは Chrome Web Store へのストア申請時にコピペで使える内容をまとめています。

---

## 基本情報

### 拡張機能名
MultiShot

### 短い説明 (short description, 最大132文字)
1クリックでPC・タブレット・スマホのWebページスクリーンショットを撮影。フルページ対応、全タブ一括キャプチャ、比較ビュー内蔵。

### 詳細説明 (detailed description)
```
MultiShot は Web 開発者・デザイナー向けのマルチデバイススクリーンショットツールです。

■ 主な機能
・1クリックで Desktop / Tablet / Mobile の3サイズを同時キャプチャ
・フルページスクショ(縦に長いページ全体)対応
・カスタムデバイスプリセットの追加・削除
・「すべてのタブをキャプチャ」で複数ページを一括取得
・キャプチャ結果を3カラム並列表示の比較ビュー
・PNG ダウンロード、クリップボードへ画像コピー
・PDF / HTML / ZIP レポートエクスポート
・キーボードショートカット対応(Cmd/Ctrl+Shift+S)

■ 特徴
・すべての処理はユーザーのローカル環境で完結
・外部サーバーへのデータ送信なし
・トラッキング・広告・分析なし
・オープンソース

■ 権限について
・debugger: ビューポートエミュレーションとスクリーンショット撮影のために Chrome DevTools Protocol を使用します。
・<all_urls>: 任意のウェブサイトをキャプチャ可能にするため必要です。ユーザーが明示的にキャプチャボタンを押した場合にのみアクセスします。

■ サポート
バグ報告・機能要望は GitHub Issues までお寄せください。
```

### カテゴリ
開発者ツール (Developer Tools)

### 言語
日本語 (将来的に英語追加予定)

---

## 権限の正当化 (Permission justifications)

CWS 申請フォームには各権限について justification の記入欄があります。以下をコピペしてください。

### `debugger` permission
```
This extension uses chrome.debugger to invoke Chrome DevTools Protocol commands:
- Emulation.setDeviceMetricsOverride: to virtually resize the viewport to
  target device dimensions (desktop, tablet, mobile) without changing the
  user's actual browser window size.
- Emulation.setUserAgentOverride: to send mobile User-Agent headers so
  sites that serve different HTML based on user agent (e.g. rakuten.co.jp)
  return the correct mobile version.
- Page.captureScreenshot with captureBeyondViewport: to capture full-page
  screenshots at each emulated viewport size.

These operations are not available through any other extension API.
The extension does not inspect or modify any debug information.
```

### `host permission: <all_urls>`
```
The extension needs access to all URLs because users must be able to
capture screenshots of any website they're currently viewing. The
extension only accesses a page when the user explicitly clicks the
capture button. No background data collection happens.

Single-purpose: multi-device screenshot capture of web pages.
```

### `activeTab`
```
Used to read the URL and title of the currently active tab when the
user triggers a capture, for display in the viewer and for generating
meaningful filenames.
```

### `storage`
```
Used to persist:
- User's custom device presets (sizes they've defined)
- Per-device enabled/disabled toggle state
- Capture settings (full page vs visible, single tab vs all tabs)
All data stays in chrome.storage.local — nothing is sent to external servers.
```

### `tabs`
```
Used to enumerate tabs in the current window for the
"Capture all tabs" feature. When active, the extension
captures each open tab sequentially and groups every result
into a single gallery viewer tab with a sidebar, live
progress updates, per-tab retry, and session-wide export.
```

---

## Single-purpose declaration

```
This extension has a single purpose: capturing screenshots of web pages
at multiple device viewport sizes (desktop, tablet, mobile) from one
click. All features (full page capture, export formats, all-tabs mode)
directly support this purpose.
```

---

## Privacy practices 回答 (プライバシー実務の宣言)

ストア申請フォームの「Privacy practices」セクションで回答する内容:

- **Personally identifiable information**: NO (collect)
- **Health information**: NO
- **Financial and payment information**: NO
- **Authentication information**: NO
- **Personal communications**: NO
- **Location**: NO
- **Web history**: NO
- **User activity**: NO
- **Website content**: YES (the screenshots themselves — captured locally only, never transmitted)

### 用途説明
```
Screenshot image data is captured locally in the user's browser (in
the service worker's memory). It is only used to display the captured
image in the extension's viewer tab, and to allow the user to
download the image as PNG or copy it to their clipboard. The image
is NEVER transmitted to any server, including the extension author's.
The data is discarded when the service worker shuts down.
```

- **Data used for the purpose described**: YES
- **Data sold to third parties**: NO
- **Data used or transferred for purposes unrelated to the item's core functionality**: NO
- **Data used or transferred to determine creditworthiness**: NO

### Privacy Policy URL
GitHub Pages などでホスト:
```
https://(YOUR_GITHUB_USERNAME).github.io/multishot/PRIVACY.html
```
もしくはリポジトリ直リンク:
```
https://github.com/(YOUR_GITHUB_USERNAME)/multishot/blob/main/PRIVACY.md
```

---

## 注意事項

- `<all_urls>` と `debugger` の組み合わせは審査が厳しめ。justification を丁寧に書くこと。
- 初回審査は通常1〜2週間かかる。更新審査は数日〜1週間。
- Chrome Web Store Developer Dashboard で年額 $5 の登録料が必要。
- スクリーンショット5枚とプロモーションタイル(440×280)が必須。
