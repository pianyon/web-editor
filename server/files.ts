import { createHash, randomBytes } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import {
	access,
	cp,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	unlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errno, HttpError } from "./errors.ts";
import { isDeniedName, type Paths } from "./paths.ts";

export const MAX_FILE = 2 * 1024 * 1024;
const MAX_LIST = 10_000;
const MAX_MATCHES = 500;
const MAX_MATCHES_PER_FILE = 100;
const SKIP_DIRS = new Set([
	"node_modules",
	"__pycache__",
	"site-packages",
	".venv",
	"venv",
	".next",
	".cache",
	".mypy_cache",
	".pytest_cache",
	".ruff_cache",
]);

export interface Entry {
	name: string;
	path: string;
	type: "dir" | "file";
	locked: boolean;
}
export interface FileData {
	path: string;
	content: string;
	hash: string;
}
export interface Match {
	line: number;
	col: number;
	len: number;
	text: string;
}
export interface FileMatches {
	path: string;
	hash: string;
	matches: Match[];
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const missing = (e: unknown) => errno(e) === "ENOENT";
const badRequest = () =>
	new HttpError(400, "bad_request", "リクエストが不正です");
const tooLarge = () =>
	new HttpError(413, "too_large", "2MBを超えるため保存できません");

async function exists(path: string) {
	try {
		await lstat(path);
		return true;
	} catch (e) {
		if (missing(e)) return false;
		throw e;
	}
}

function decode(buf: Buffer): string {
	if (buf.includes(0))
		throw new HttpError(415, "binary", "バイナリファイルは編集できません");
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			buf,
		);
	} catch {
		throw new HttpError(
			415,
			"encoding",
			"UTF-8以外の文字コードのため編集できません",
		);
	}
}

function literal(query: unknown, caseSensitive: boolean) {
	if (
		typeof query !== "string" ||
		!query ||
		query.length > 500 ||
		query.includes("\n")
	) {
		throw new HttpError(400, "bad_query", "検索語が不正です");
	}
	return new RegExp(
		query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
		caseSensitive ? "g" : "gi",
	);
}

export class Files {
	private paths: Paths;
	private trashDir: string;
	private tail: Promise<unknown> = Promise.resolve();

	constructor(paths: Paths, dataDir: string) {
		this.paths = paths;
		this.trashDir = join(dataDir, "trash");
	}

	/** 照合と書き込みの間に別の変更が割り込まないよう、変更操作は直列にする */
	private locked<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.tail.then(fn);
		this.tail = run.catch(() => {});
		return run;
	}

	async tree(input: unknown): Promise<Entry[]> {
		const { rel, abs } = await this.paths.existing(input);
		let dirents: Dirent[];
		try {
			dirents = await readdir(abs, { withFileTypes: true });
		} catch (e) {
			if (errno(e) === "ENOTDIR")
				throw new HttpError(400, "not_dir", "フォルダではありません");
			throw e;
		}
		const out: Entry[] = [];
		for (const d of dirents) {
			if (d.name === ".git" || d.name === "__pycache__") continue;
			const path = rel ? `${rel}/${d.name}` : d.name;
			let isDir = d.isDirectory();
			let locked =
				isDeniedName(d.name) || this.paths.isPrivate(join(abs, d.name));
			if (d.isSymbolicLink()) {
				try {
					isDir = (
						await stat((await this.paths.existing(path)).abs)
					).isDirectory();
				} catch {
					locked = true; // リンク切れ、範囲外、機密
				}
			} else if (!isDir && !d.isFile()) continue;
			out.push({ name: d.name, path, type: isDir ? "dir" : "file", locked });
		}
		return out.sort((a, b) =>
			a.type === b.type
				? a.name.localeCompare(b.name, "ja", { numeric: true })
				: a.type === "dir"
					? -1
					: 1,
		);
	}

	/** 依存パッケージ、仮想環境、リンク、機密ファイルを除いた全ファイル */
	async list(): Promise<string[]> {
		const out: string[] = [];
		const walk = async (rel: string): Promise<void> => {
			let dirents: Dirent[];
			try {
				dirents = await readdir(join(this.paths.root, rel), {
					withFileTypes: true,
				});
			} catch (e) {
				if (missing(e) || errno(e) === "EACCES") return;
				throw e;
			}
			if (dirents.some((d) => d.name === "pyvenv.cfg")) return;
			if (this.paths.isPrivate(join(this.paths.root, rel))) return;
			for (const d of dirents) {
				if (out.length >= MAX_LIST) return;
				if (isDeniedName(d.name)) continue;
				const path = rel ? `${rel}/${d.name}` : d.name;
				if (d.isFile()) out.push(path);
				else if (d.isDirectory() && !SKIP_DIRS.has(d.name)) await walk(path);
			}
		};
		await walk("");
		return out;
	}

	private async load(
		abs: string,
	): Promise<{ content: string; hash: string; mode: number }> {
		const st = await stat(abs);
		if (!st.isFile())
			throw new HttpError(400, "not_file", "ファイルではありません");
		if (st.size > MAX_FILE)
			throw new HttpError(
				413,
				"too_large",
				"2MBを超えるファイルは編集できません",
			);
		const buf = await readFile(abs);
		return { content: decode(buf), hash: sha(buf), mode: st.mode & 0o777 };
	}

	async read(input: unknown): Promise<FileData> {
		const { rel, abs } = await this.paths.existing(input);
		const { content, hash } = await this.load(abs);
		return { path: rel, content, hash };
	}

	/** 途中で止まっても元ファイルが壊れないよう、別名で書ききってから差し替える */
	private async atomicWrite(abs: string, data: Buffer, mode: number) {
		const tmp = join(
			dirname(abs),
			`.${randomBytes(8).toString("hex")}.web-editor.tmp`,
		);
		try {
			const fh = await open(tmp, "wx", 0o600);
			try {
				await fh.writeFile(data);
				await fh.chmod(mode);
				await fh.sync();
			} finally {
				await fh.close();
			}
			await rename(tmp, abs);
		} catch (e) {
			await unlink(tmp).catch(() => {});
			throw e;
		}
	}

	private async replaceContent(
		abs: string,
		content: string,
		baseHash: unknown,
	) {
		const data = Buffer.from(content, "utf8");
		if (data.length > MAX_FILE) throw tooLarge();
		const current = await this.load(abs);
		if (current.hash !== baseHash) {
			throw new HttpError(409, "conflict", "別の場所で変更されています", {
				hash: current.hash,
			});
		}
		await access(abs, constants.W_OK).catch(() => {
			throw new HttpError(403, "read_only", "書き込み権限がありません");
		});
		const hash = sha(data);
		if (hash !== current.hash) await this.atomicWrite(abs, data, current.mode);
		return hash;
	}

	write(
		input: unknown,
		content: unknown,
		baseHash: unknown,
	): Promise<{ hash: string }> {
		return this.locked(async () => {
			if (typeof content !== "string" || typeof baseHash !== "string")
				throw badRequest();
			const { abs } = await this.paths.existing(input);
			return { hash: await this.replaceContent(abs, content, baseHash) };
		});
	}

	create(
		input: unknown,
		type: unknown,
		content: unknown = "",
	): Promise<{ path: string }> {
		return this.locked(async () => {
			if ((type !== "file" && type !== "dir") || typeof content !== "string")
				throw badRequest();
			if (Buffer.byteLength(content) > MAX_FILE) throw tooLarge();
			const { rel, abs } = await this.paths.entry(input);
			try {
				if (type === "dir") {
					await mkdir(abs);
				} else {
					const fh = await open(abs, "wx", 0o644);
					try {
						await fh.writeFile(content);
					} finally {
						await fh.close();
					}
				}
			} catch (e) {
				if (errno(e) === "EEXIST")
					throw new HttpError(409, "exists", "同じ名前がすでにあります");
				throw e;
			}
			return { path: rel };
		});
	}

	rename(from: unknown, to: unknown): Promise<{ path: string }> {
		return this.locked(async () => {
			const src = await this.paths.entry(from);
			const dst = await this.paths.entry(to);
			if (!(await exists(src.abs)))
				throw new HttpError(404, "not_found", "見つかりません");
			if (await exists(dst.abs))
				throw new HttpError(409, "exists", "同じ名前がすでにあります");
			if (dst.abs.startsWith(src.abs + "/"))
				throw new HttpError(400, "bad_path", "自分自身の中へは移動できません");
			await rename(src.abs, dst.abs);
			return { path: dst.rel };
		});
	}

	/** 完全には消さず、データ用フォルダのゴミ箱へ移す */
	trash(input: unknown): Promise<{ trashed: string }> {
		return this.locked(async () => {
			const { rel, abs } = await this.paths.entry(input);
			if (!(await exists(abs)))
				throw new HttpError(404, "not_found", "見つかりません");
			const stamp = new Date().toISOString().replace(/[:.]/g, "-");
			const dest = join(
				this.trashDir,
				`${stamp}-${randomBytes(3).toString("hex")}`,
				rel,
			);
			await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
			try {
				await rename(abs, dest);
			} catch (e) {
				if (errno(e) !== "EXDEV") throw e;
				// ゴミ箱が別のディスクにある場合は、コピーし終えてから元を消す
				await cp(abs, dest, {
					recursive: true,
					verbatimSymlinks: true,
					preserveTimestamps: true,
				});
				await rm(abs, { recursive: true });
			}
			return { trashed: dest };
		});
	}

	async search(
		query: unknown,
		caseSensitive: boolean,
	): Promise<{ files: FileMatches[]; truncated: boolean }> {
		const re = literal(query, caseSensitive);
		const files: FileMatches[] = [];
		let total = 0;
		let truncated = false;
		for (const rel of await this.list()) {
			let data;
			try {
				data = await this.load(join(this.paths.root, rel));
			} catch (e) {
				if (e instanceof HttpError || missing(e) || errno(e) === "EACCES")
					continue;
				throw e;
			}
			const matches: Match[] = [];
			const lines = data.content.split("\n");
			scan: for (let i = 0; i < lines.length; i++) {
				for (const m of lines[i].matchAll(re)) {
					if (total >= MAX_MATCHES || matches.length >= MAX_MATCHES_PER_FILE) {
						truncated = true;
						break scan;
					}
					total++;
					const text = lines[i]
						.slice(Math.max(0, m.index - 40), m.index + 120)
						.trim();
					matches.push({ line: i + 1, col: m.index, len: m[0].length, text });
				}
			}
			if (matches.length) files.push({ path: rel, hash: data.hash, matches });
			if (truncated && total >= MAX_MATCHES) break;
		}
		return { files, truncated };
	}

	/** 検索時から変わっていないファイルだけを置換し、飛ばしたものは理由つきで返す */
	replace(
		query: unknown,
		replacement: unknown,
		caseSensitive: boolean,
		targets: unknown,
	) {
		return this.locked(async () => {
			if (
				typeof replacement !== "string" ||
				!Array.isArray(targets) ||
				targets.length > MAX_MATCHES
			)
				throw badRequest();
			const re = literal(query, caseSensitive);
			const changed: string[] = [];
			const failed: { path: string; message: string }[] = [];
			for (const t of targets as { path?: unknown; hash?: unknown }[]) {
				try {
					const { rel, abs } = await this.paths.existing(t?.path);
					const { content } = await this.load(abs);
					await this.replaceContent(
						abs,
						content.replace(re, () => replacement),
						t.hash,
					);
					changed.push(rel);
				} catch (e) {
					if (!(e instanceof HttpError)) console.error(e);
					failed.push({
						path: String(t?.path),
						message:
							e instanceof HttpError ? e.message : "書き込みに失敗しました",
					});
				}
			}
			return { changed, failed };
		});
	}
}
