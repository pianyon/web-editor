import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

export interface Config {
	root: string;
	dataDir: string;
	distDir: string;
	/** 数字ならループバックのTCPポート、それ以外はUnixソケットのパス */
	listen: string;
}

/** シェルを通らない設定（systemdなど）でも "~/" を書けるようにする */
const expand = (path: string) =>
	resolve(
		path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path,
	);

/** 画面に出すための短い表記 */
export function displayPath(path: string): string {
	const home = homedir();
	return path === home || path.startsWith(home + sep)
		? `~${path.slice(home.length)}`
		: path;
}

/** 編集対象は、引数、環境変数、~/script の順に決まる */
export function loadConfig(
	env: NodeJS.ProcessEnv = process.env,
	rootArg?: string,
): Config {
	const dataDir = expand(env.WEB_EDITOR_DATA || "~/.local/share/web-editor");
	const listen = env.WEB_EDITOR_LISTEN || join(dataDir, "http.sock");
	return {
		root: expand(rootArg || env.WEB_EDITOR_ROOT || "~/script"),
		dataDir,
		distDir: resolve(import.meta.dirname, "../dist"),
		listen: /^\d+$/.test(listen) ? listen : expand(listen),
	};
}
