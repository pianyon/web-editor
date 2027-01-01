import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

/** TCPのアドレスか、Unixソケットのパス */
export type Listen = { host: string; port: number } | { path: string };

export interface Config {
	root: string;
	dataDir: string;
	distDir: string;
	listen: Listen;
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

/** "8526"、"0.0.0.0:8526"、"[::]:8526"、"/path/to.sock" を受け付ける */
export function parseListen(value: string): Listen {
	if (/^(~?\/|unix:)/.test(value))
		return { path: expand(value.replace(/^unix:/, "")) };
	const m = /^(?:(?:\[([\da-f:.]+)\]|([\w.-]+)):)?(\d{1,5})$/i.exec(value);
	const port = Number(m?.[3]);
	if (!m || port < 1 || port > 65535)
		throw new Error(
			`WEB_EDITOR_LISTEN が不正です: ${value}（例: 0.0.0.0:8526）`,
		);
	return { host: m[1] ?? m[2] ?? "127.0.0.1", port };
}

/** 編集対象は、引数、環境変数、~/script の順に決まる */
export function loadConfig(
	env: NodeJS.ProcessEnv = process.env,
	rootArg?: string,
): Config {
	return {
		root: expand(rootArg || env.WEB_EDITOR_ROOT || "~/script"),
		dataDir: expand(
			env.WEB_EDITOR_DATA || join("~", ".local/share/web-editor"),
		),
		distDir: resolve(import.meta.dirname, "../dist"),
		// 他の端末への公開は、明示したときだけにする
		listen: parseListen(env.WEB_EDITOR_LISTEN || "127.0.0.1:8526"),
	};
}
