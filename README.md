# Script Editor

サーバー上の指定したフォルダを、iPhone・iPad・PCのブラウザから編集するエディタ。Tailscaleのネットワーク（tailnet）内だけに公開し、さらにパスワードで保護する。

- 100以上の言語のシンタックスハイライト、オートインデント
- Python、JavaScript / TypeScript の補完と構文エラー表示、自作スニペット
- ソフトキーボードの上に出る補助キー（記号、矢印、選択、行操作、Undo / Redo）
- 複数タブ、全ファイルの検索・置換、整形、ファイルの作成・改名・削除
- 未保存の内容の自動復元と、ほかの場所での変更の上書き防止

プログラムの実行やGit操作の機能は持たない。

## 必要なもの

- Node.js 24以上
- Tailscale（サーバーと、使う端末の両方）
- 常駐させる場合は、systemdのあるLinux

## 導入

### 1. 取得とビルド

```sh
git clone https://github.com/pianyon/web-editor.git
cd web-editor
npm ci
npm run build
```

非公開リポジトリのため、cloneには権限のあるGitHubアカウントでの認証が必要（`gh repo clone pianyon/web-editor` でもよい）。

### 2. パスワードを設定する

```sh
npm run password
```

10文字以上。設定するまでログインできない。

### 3. 編集対象のフォルダを決めて、動かしてみる

```sh
npm start -- ~/projects
```

`編集対象: …` と `unix:…/http.sock` が表示されれば起動している。Ctrl+Cで止める。

編集対象（ルートパス）は、次の順に最初に見つかったものを使う。

1. 起動時の引数: `npm start -- /path/to/dir`
2. 環境変数: `WEB_EDITOR_ROOT=/path/to/dir`
3. 既定値: `~/script`

フォルダはあらかじめ作っておく。ホーム全体のような広い範囲は避け、編集したいものだけが入ったフォルダを指定する。機密ファイルは名前で判定して除外しているだけで、すべては防げない。

### 4. 常駐させる（Linux / systemd）

`web-editor` のフォルダで、1行目を編集したいフォルダに変えて実行する。

```sh
ROOT="$HOME/projects"
mkdir -p ~/.config/systemd/user
sed -e "s|@APP@|$PWD|" -e "s|@ROOT@|$ROOT|" -e "s|@NODE@|$(command -v node)|" \
  web-editor.service > ~/.config/systemd/user/web-editor.service
systemctl --user daemon-reload
systemctl --user enable --now web-editor
systemctl --user status web-editor
```

ログインしていない間も動かすには `sudo loginctl enable-linger "$USER"` を一度だけ実行する。

ルートを変えるとき、Node.jsを更新してパスが変わったとき、このフォルダを移動したときは、同じ手順で作り直して `systemctl --user restart web-editor` を実行する。

### 5. tailnet内に公開する

```sh
sudo tailscale serve --bg --http=8526 unix:$HOME/.local/share/web-editor/http.sock
```

Tailscaleにつないだ端末で `http://<マシン名>:8526` を開く。iPhone / iPadでは、共有メニューの「ホーム画面に追加」で全画面のアプリとして使える。

- 公開をやめる: `sudo tailscale serve --http=8526 off`
- Unixソケットを使えない環境では、`WEB_EDITOR_LISTEN=8526` を付けて起動し（127.0.0.1だけで待ち受ける）、`tailscale serve --bg --http=8526 http://127.0.0.1:8526` で公開する。
- インターネットに公開する `tailscale funnel` は使わない。

## 更新

```sh
git pull
npm ci
npm run build
systemctl --user restart web-editor
```

## 設定（環境変数）

| 変数 | 既定値 | 内容 |
|---|---|---|
| `WEB_EDITOR_ROOT` | `~/script` | 編集対象のフォルダ。起動時の引数があればそちらを優先する |
| `WEB_EDITOR_DATA` | `~/.local/share/web-editor` | パスワードのハッシュ、セッション、スニペット、ゴミ箱の置き場所 |
| `WEB_EDITOR_LISTEN` | `<WEB_EDITOR_DATA>/http.sock` | Unixソケットのパス。数字だけなら127.0.0.1のポート |

`WEB_EDITOR_DATA` を変えた場合は、`npm run password` も同じ値を付けて実行する。1台で複数のルートを使い分けるには、`WEB_EDITOR_DATA` と公開ポートを分けて、もう1つ起動する。

## 補完の範囲

すべてブラウザ内で処理する。変数の型は、代入・型注釈・`with` などから簡易に推定する。

- Python: 標準ライブラリ、組み込み型、`self` の属性
- JavaScript / TypeScript: ブラウザのAPI、Node.jsの標準モジュール、組み込み型、`this` の属性
- 共通: 構文、開いているタブの単語、スニペット

pipやnpmで入れたパッケージと、開いていない自作ファイルの中身は補完に出ない。

## 保存と安全対策

- 開いた後に別の場所で変更されたファイルは、確認なしに上書きしない。
- 未保存の内容は端末内にルートごとに残し、次に開いたときに復元する。ログアウトすると、その端末の下書きはすべて消える。
- 削除したものは `<WEB_EDITOR_DATA>/trash/` に移す。自動では消さない。
- `.env`、cookie、秘密鍵など機密らしい名前のファイルと、`WEB_EDITOR_DATA` の中は開けない。名前の判定は `server/paths.ts` の `isDeniedName`。
- 2MBを超えるファイル、バイナリ、UTF-8以外のファイルは編集できない。
- ファイル名での絞り込みと全体検索の対象は、先頭の1万ファイルまで。
- ログインは30日間有効。パスワードを変えると、すべての端末で無効になる。

## 開発

```sh
WEB_EDITOR_LISTEN=8526 npm start -- ~/projects   # API
npm run dev                        # 画面（http://127.0.0.1:5199）
npm test                           # サーバーと補完の推論
npx playwright install chromium    # 初回だけ
npm run build && npm run e2e       # ブラウザ操作。導入済みのChromiumを使うなら CHROMIUM_PATH を指定
npm run symbols                    # 補完データの再生成（要Python 3。Python / Nodeを更新したとき）
```
