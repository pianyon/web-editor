import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { errno, HttpError } from "./errors.ts";

const DENIED_NAMES = new Set([
	".git",
	".ssh",
	".aws",
	".docker",
	".kube",
	".gnupg",
	".netrc",
	".npmrc",
	".pypirc",
	".git-credentials",
	"id_rsa",
	"id_ed25519",
	"id_ecdsa",
	"id_dsa",
]);
const DATA_EXT = new Set([
	"",
	"txt",
	"json",
	"jsonl",
	"yaml",
	"yml",
	"toml",
	"ini",
	"cfg",
	"conf",
	"csv",
	"xml",
	"bak",
]);

/** 機密らしい名前か。get_cookies.py のようなソースコードは対象外にする。 */
export function isDeniedName(raw: string): boolean {
	const name = raw.toLowerCase();
	if (DENIED_NAMES.has(name)) return true;
	if (/\.(pem|key|p12|pfx|kdbx)$/.test(name)) return true;
	if (/\.env(\.|$)/.test(name))
		return !/\.(example|sample|template|dist|d\.ts|js|ts|mjs|py)$/.test(name);
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot + 1) : "";
	if (!DATA_EXT.has(ext)) return false;
	return (
		/cookie|secret|credential|passw(or)?d/.test(stem) ||
		/(^|[._-])tokens?$/.test(stem)
	);
}

export const isDenied = (rel: string) => rel.split("/").some(isDeniedName);

const within = (dir: string, abs: string) =>
	abs === dir || abs.startsWith(dir.endsWith(sep) ? dir : dir + sep);

const denied = () =>
	new HttpError(403, "denied", "機密ファイルの可能性があるため開けません");

export class Paths {
	root: string;
	private dataDir: string;
	private constructor(root: string, dataDir: string) {
		this.root = root;
		this.dataDir = dataDir;
	}
	static async open(root: string, dataDir: string) {
		const isDir = await stat(root).then(
			(s) => s.isDirectory(),
			() => false,
		);
		if (!isDir) throw new Error(`編集対象のフォルダがありません: ${root}`);
		return new Paths(await realpath(root), await realpath(dataDir));
	}

	/** パスワード情報などを置くデータ用フォルダ。編集対象の中にあっても触らせない */
	isPrivate(abs: string) {
		return within(this.dataDir, abs);
	}

	/** 入力を検証する。受け付けるのは "a/b" 形式だけで、ルート自身は "" */
	normalize(input: unknown): string {
		if (
			typeof input !== "string" ||
			input.length > 4096 ||
			/[\0-\x1f]/.test(input)
		) {
			throw new HttpError(400, "bad_path", "パスが不正です");
		}
		if (input === "") return "";
		if (input.split("/").some((p) => p === "" || p === "." || p === "..")) {
			throw new HttpError(400, "bad_path", "パスが不正です");
		}
		if (isDenied(input)) throw denied();
		return input;
	}

	toRel(abs: string) {
		return relative(this.root, abs).split(sep).join("/");
	}

	/** シンボリックリンクを解決したうえで、ルート内・非機密であることを確かめる */
	async existing(input: unknown): Promise<{ rel: string; abs: string }> {
		const rel = this.normalize(input);
		let abs: string;
		try {
			abs = await realpath(join(this.root, rel));
		} catch (e) {
			if (errno(e) === "ENOENT" || errno(e) === "ENOTDIR")
				throw new HttpError(404, "not_found", "見つかりません");
			throw e;
		}
		if (!within(this.root, abs)) {
			throw new HttpError(403, "outside", "編集対象フォルダの外は開けません");
		}
		if (isDenied(this.toRel(abs)) || this.isPrivate(abs)) throw denied();
		return { rel, abs };
	}

	/** リンク自体を操作する（作成・改名・削除）ためのパス。親だけを解決する */
	async entry(input: unknown): Promise<{ rel: string; abs: string }> {
		const rel = this.normalize(input);
		if (rel === "")
			throw new HttpError(400, "bad_path", "ルートフォルダは操作できません");
		const parent = dirname(rel);
		const dir = await this.existing(parent === "." ? "" : parent);
		const abs = join(dir.abs, basename(rel));
		// データ用フォルダを含むフォルダごと動かされるのも防ぐ
		if (this.isPrivate(abs) || within(abs, this.dataDir)) throw denied();
		return { rel, abs };
	}
}
