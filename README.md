# Script Editor

サーバー上の指定したフォルダを、iPhone・iPad・PCのブラウザから編集するエディタ。自宅や社内のLANで使うことを基本とし、パスワードで保護する。外出先からはTailscaleなどのVPNを通して使う。

- 100以上の言語のシンタックスハイライト、オートインデント
- Python、JavaScript / TypeScript の補完と構文エラー表示、自作スニペット
- ソフトキーボードの上に出る補助キー（記号、矢印、選択、行操作、Undo / Redo）
- 複数タブ、全ファイルの検索・置換、整形、ファイルの作成・改名・削除
- 未保存の内容の自動復元と、ほかの場所での変更の上書き防止

プログラムの実行やGit操作の機能は持たない。

## 必要なもの

- Node.js 24以上
- 常駐させる場合は、systemdのあるLinux
- 外出先から使う場合は、TailscaleなどのVPN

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
WEB_EDITOR_LISTEN=0.0.0.0:8526 npm start -- ~/projects
```

`http://192.168.1.10:8526` のようなURLが表示されるので、同じLANにつないだiPhoneやPCで開く。止めるにはCtrl+Cを押す。

編集対象（ルートパス）は、次の順に最初に見つかったものを使う。

1. 起動時の引数: `npm start -- /path/to/dir`
2. 環境変数: `WEB_EDITOR_ROOT=/path/to/dir`
3. 既定値: `~/script`

フォルダはあらかじめ作っておく。ホーム全体のような広い範囲は避け、編集したいものだけが入ったフォルダを指定する。機密ファイルは名前で判定して除外しているだけで、すべては防げない。

`WEB_EDITOR_LISTEN` を省くと `127.0.0.1:8526` になり、そのマシンのブラウザからしか開けない。

開けないときは、サーバーのファイアウォールを確認する。ufwの場合の例（アドレスは自分のLANに合わせる）:

```sh
sudo ufw allow from 192.168.1.0/24 to any port 8526 proto tcp
```

> [!WARNING]
> この方法の通信は暗号化されず、パスワードや編集内容を同じネットワークの他人に読み取られる可能性がある。自宅など信頼できるLANだけで使い、公衆Wi-Fiや、インターネットから直接届くサーバー（VPSなど）では使わない。ルーターのポート開放もしない。その場合は「外出先から使う」か「HTTPSで使う」の方法を使う。

### 4. 常駐させる（Linux / systemd）

`web-editor` のフォルダで、1行目を編集したいフォルダに変えて実行する。

```sh
ROOT="$HOME/projects"
LISTEN="0.0.0.0:8526"
mkdir -p ~/.config/systemd/user
sed -e "s|@APP@|$PWD|" -e "s|@ROOT@|$ROOT|" -e "s|@LISTEN@|$LISTEN|" -e "s|@NODE@|$(command -v node)|" \
  web-editor.service > ~/.config/systemd/user/web-editor.service
systemctl --user daemon-reload
systemctl --user enable --now web-editor
systemctl --user status web-editor
```

ログインしていない間も動かすには `sudo loginctl enable-linger "$USER"` を一度だけ実行する。

ルートや待ち受け方法を変えるとき、Node.jsを更新してパスが変わったとき、このフォルダを移動したときは、同じ手順で作り直して `systemctl --user restart web-editor` を実行する。

### 5. ホーム画面に追加する（iPhone / iPad）

Safariの共有メニューから「ホーム画面に追加」を選ぶと、全画面のアプリとして使える。サーバーのIPアドレスが変わると開けなくなるため、ルーターの設定で固定しておく。

## 外出先から使う（Tailscale）

サーバーと端末の両方をTailscaleにつなぐと、通信は暗号化され、外出先からも使える。LANには公開せず、Tailscaleのネットワーク（tailnet）内だけに公開する。

1. 手順4の `LISTEN` を `127.0.0.1:8526` にして登録する。
2. 次を実行する。

   ```sh
   sudo tailscale serve --bg --http=8526 http://127.0.0.1:8526
   ```

3. Tailscaleにつないだ端末で `http://<マシン名>:8526` を開く。

公開をやめるには `sudo tailscale serve --http=8526 off` を実行する。インターネットに公開する `tailscale funnel` は使わない。

LANとTailscaleの両方で使うなら、`tailscale serve` は使わず、`LISTEN` を `0.0.0.0:8526` のままにして `http://<サーバーのTailscaleのIPアドレス>:8526` を開く。

## HTTPSで使う（リバースプロキシ）

証明書を用意できるドメインがあれば、CaddyなどのリバースプロキシでHTTPSにできる。`LISTEN` は `127.0.0.1:8526` にする。Caddyfileの例:

```
editor.example.com {
	reverse_proxy 127.0.0.1:8526
}
```

ほかのプロキシを使う場合は、`Host` を元のまま渡し、`X-Forwarded-Proto` に `https` を設定する。`Host` が変わると、ログインや保存が「許可されていない送信元です」で失敗する。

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
| `WEB_EDITOR_LISTEN` | `127.0.0.1:8526` | 待ち受けるアドレスとポート。`0.0.0.0:8526` でLANに公開する。`/` か `~/` で始めるとUnixソケットのパスになる |

`WEB_EDITOR_DATA` を変えた場合は、`npm run password` も同じ値を付けて実行する。1台で複数のルートを使い分けるには、`WEB_EDITOR_DATA` と `WEB_EDITOR_LISTEN` のポートを分けて、もう1つ起動する。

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
- ログインに5回続けて失敗すると、どの端末からも30秒以上ログインできなくなる（最長15分）。ログイン済みの端末には影響しない。

## 開発

```sh
npm start -- ~/projects            # API
npm run dev                        # 画面（http://127.0.0.1:5199）
npm test                           # サーバーと補完の推論
npx playwright install chromium    # 初回だけ
npm run build && npm run e2e       # ブラウザ操作。導入済みのChromiumを使うなら CHROMIUM_PATH を指定
npm run symbols                    # 補完データの再生成（要Python 3。Python / Nodeを更新したとき）
```
