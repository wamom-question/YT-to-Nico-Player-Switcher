# YT to Nico Player Switcher

YouTubeの視聴ページを開いたとき、対応するニコニコ動画があれば自動でニコニコ動画プレイヤー（埋め込み）に切り替えるユーザースクリプトです。

## 導入方法

1. ブラウザにユーザースクリプトマネージャー（Tampermonkey / ScriptCat など）をインストールします。
2. 新規スクリプトを作成し、配布されている `.user.js` のコードを貼り付けて保存します。
　 (あるいは[こちらから](https://github.com/wamom-question/YT-to-Nico-Player-Switcher/raw/refs/heads/main/YT%20to%20Nico%20Player%20Switcher.user.js ))
3. `https://www.youtube.com/*` にアクセスすると自動で動作します。
> [!WARNING]
> `GM_xmlhttpRequest` および `@connect snapshot.search.nicovideo.jp` を使用しているため、ユーザースクリプトマネージャー側の外部通信許可設定が有効になっていることを確認してください。

## 使い方・カスタマイズ

### 手動で動画IDを指定する

自動検索の結果を固定したい場合や、タイトルだけでは判別しづらい動画がある場合は、`VIDEO_MAP` に追記します。

```javascript
const VIDEO_MAP = {
  // 'YouTubeのvideoId': 'sm...',
};
