import type { Snippet } from "../../server/app.ts";
import type { Entry, FileData, FileMatches } from "../../server/files.ts";

export type { Entry, FileData, FileMatches, Snippet };

export class ApiError extends Error {
	code: string;
	hash?: string;
	constructor(code: string, message: string, hash?: string) {
		super(message);
		this.code = code;
		this.hash = hash;
	}
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn: () => void) => {
	onUnauthorized = fn;
};

async function call<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	let res: Response;
	let data: any;
	try {
		res = await fetch(`/api/${path}`, {
			method,
			headers: body === undefined ? {} : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(20_000),
		});
		data = await res.json();
	} catch {
		throw new ApiError("offline", "サーバーに接続できません");
	}
	if (res.ok) return data as T;
	if (data.code === "login_required") onUnauthorized();
	throw new ApiError(
		data.code ?? "unknown",
		data.message ?? `エラー (${res.status})`,
		data.hash,
	);
}

const e = encodeURIComponent;
export const api = {
	session: () => call<{ root: string }>("GET", "session"),
	login: (password: string) => call("POST", "login", { password }),
	logout: () => call("POST", "logout"),
	tree: (path: string) => call<Entry[]>("GET", `tree?path=${e(path)}`),
	files: () => call<string[]>("GET", "files"),
	read: (path: string) => call<FileData>("GET", `file?path=${e(path)}`),
	write: (path: string, content: string, baseHash: string) =>
		call<{ hash: string }>("PUT", "file", { path, content, baseHash }),
	create: (path: string, type: "file" | "dir", content = "") =>
		call("POST", "create", { path, type, content }),
	rename: (from: string, to: string) => call("POST", "rename", { from, to }),
	trash: (path: string) => call<{ trashed: string }>("POST", "trash", { path }),
	search: (q: string, caseSensitive: boolean) =>
		call<{ files: FileMatches[]; truncated: boolean }>(
			"GET",
			`search?q=${e(q)}&case=${caseSensitive ? 1 : 0}`,
		),
	replace: (
		query: string,
		replacement: string,
		caseSensitive: boolean,
		targets: { path: string; hash: string }[],
	) =>
		call<{ changed: string[]; failed: { path: string; message: string }[] }>(
			"POST",
			"replace",
			{ query, replacement, caseSensitive, targets },
		),
	snippets: () => call<Snippet[]>("GET", "snippets"),
	saveSnippets: (snippets: Snippet[]) => call("PUT", "snippets", { snippets }),
};
