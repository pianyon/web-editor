import { readFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { extname, join } from "node:path";
import { Auth, readJson, SESSION_MS, writePrivate } from "./auth.ts";
import { type Config, displayPath } from "./config.ts";
import { errno, HttpError } from "./errors.ts";
import { Files } from "./files.ts";
import { Paths } from "./paths.ts";

const COOKIE = "web_editor_session";
const MAX_BODY = 14 * 1024 * 1024; // 2MBの本文がJSONのエスケープで膨らんでも収まる大きさ
const MAX_LOGIN_BODY = 16 * 1024; // ログイン前は誰でも送れるため、小さく抑える
const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".wasm": "application/wasm",
	".webmanifest": "application/manifest+json",
};
const HEADERS = {
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
		"img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
};

export interface Snippet {
	lang: string;
	prefix: string;
	body: string;
}

function parseSnippets(v: unknown): Snippet[] {
	const valid =
		Array.isArray(v) &&
		v.length <= 500 &&
		v.every(
			(s) =>
				s &&
				typeof s.lang === "string" &&
				s.lang.length < 50 &&
				typeof s.prefix === "string" &&
				/^\S{1,50}$/.test(s.prefix) &&
				typeof s.body === "string" &&
				s.body.length <= 20_000,
		);
	if (!valid)
		throw new HttpError(400, "bad_request", "スニペットの形式が不正です");
	return (v as Snippet[]).map(({ lang, prefix, body }) => ({
		lang,
		prefix,
		body,
	}));
}

function cookieToken(req: IncomingMessage) {
	for (const part of (req.headers.cookie ?? "").split(";")) {
		const [k, v] = part.trim().split("=");
		if (k === COOKIE) return v;
	}
}

/** 同じホストの別ポートはSameSiteでは防げないため、Originをポートまで照合する */
function requireSameOrigin(req: IncomingMessage) {
	const { origin, host } = req.headers;
	if (!host || (origin !== `http://${host}` && origin !== `https://${host}`)) {
		throw new HttpError(403, "bad_origin", "許可されていない送信元です");
	}
}

async function readBody(
	req: IncomingMessage,
	limit = MAX_BODY,
): Promise<Record<string, unknown>> {
	if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
		throw new HttpError(415, "bad_type", "JSONで送信してください");
	}
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const c of req) {
		size += c.length;
		if (size > limit)
			throw new HttpError(413, "too_large", "データが大きすぎます");
		chunks.push(c);
	}
	let value: unknown;
	try {
		value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new HttpError(400, "bad_json", "JSONが不正です");
	}
	if (!value || typeof value !== "object")
		throw new HttpError(400, "bad_json", "JSONが不正です");
	return value as Record<string, unknown>;
}

export async function createApp(
	config: Omit<Config, "listen">,
): Promise<{ server: Server; auth: Auth }> {
	const auth = new Auth(config.dataDir);
	const files = new Files(
		await Paths.open(config.root, config.dataDir),
		config.dataDir,
	);
	const snippetFile = join(config.dataDir, "snippets.json");

	function setCookie(
		req: IncomingMessage,
		res: ServerResponse,
		value: string,
		maxAge: number,
	) {
		const secure =
			req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
		res.setHeader(
			"Set-Cookie",
			`${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
		);
	}

	async function api(
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
	): Promise<unknown> {
		const route = `${req.method} ${url.pathname.slice("/api/".length)}`;
		const q = (k: string) => url.searchParams.get(k) ?? "";
		if (req.method !== "GET") requireSameOrigin(req);
		if (route === "POST login") {
			const token = await auth.login((await readBody(req, MAX_LOGIN_BODY)).password);
			setCookie(req, res, token, SESSION_MS / 1000);
			return { ok: true };
		}
		const token = cookieToken(req);
		if (!auth.check(token))
			throw new HttpError(401, "login_required", "ログインしてください");

		switch (route) {
			case "GET session":
				return { root: displayPath(config.root) };
			case "GET tree":
				return files.tree(q("path"));
			case "GET files":
				return files.list();
			case "GET file":
				return files.read(q("path"));
			case "GET search":
				return files.search(q("q"), q("case") === "1");
			case "GET snippets":
				return readJson<Snippet[]>(snippetFile) ?? [];
			case "POST logout":
				auth.logout(token);
				setCookie(req, res, "", 0);
				return { ok: true };
		}
		if (req.method === "GET")
			throw new HttpError(404, "not_found", "見つかりません");
		const b = await readBody(req);
		switch (route) {
			case "PUT file":
				return files.write(b.path, b.content, b.baseHash);
			case "POST create":
				return files.create(b.path, b.type, b.content);
			case "POST rename":
				return files.rename(b.from, b.to);
			case "POST trash":
				return files.trash(b.path);
			case "POST replace":
				return files.replace(
					b.query,
					b.replacement,
					b.caseSensitive === true,
					b.targets,
				);
			case "PUT snippets":
				writePrivate(snippetFile, parseSnippets(b.snippets));
				return { ok: true };
		}
		throw new HttpError(404, "not_found", "見つかりません");
	}

	async function asset(req: IncomingMessage, res: ServerResponse, url: URL) {
		if (req.method !== "GET" && req.method !== "HEAD")
			throw new HttpError(405, "bad_method", "許可されていない操作です");
		const path = url.pathname === "/" ? "/index.html" : url.pathname;
		if (!/^(\/[\w-][\w.-]*)+$/.test(path))
			throw new HttpError(404, "not_found", "見つかりません");
		let data: Buffer;
		try {
			data = await readFile(join(config.distDir, path));
		} catch (e) {
			if (["ENOENT", "EISDIR", "ENOTDIR"].includes(errno(e) ?? ""))
				throw new HttpError(404, "not_found", "見つかりません");
			throw e;
		}
		res.setHeader(
			"Content-Type",
			MIME[extname(path)] ?? "application/octet-stream",
		);
		res.setHeader(
			"Cache-Control",
			path.startsWith("/assets/")
				? "public, max-age=31536000, immutable"
				: "no-cache",
		);
		res.end(req.method === "HEAD" ? undefined : data);
	}

	const server = createServer(async (req, res) => {
		for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
		try {
			const url = new URL(req.url ?? "/", "http://localhost");
			if (!url.pathname.startsWith("/api/")) return await asset(req, res, url);
			res.setHeader("Cache-Control", "no-store");
			const result = await api(req, res, url);
			res.setHeader("Content-Type", "application/json; charset=utf-8");
			res.end(JSON.stringify(result));
		} catch (e) {
			const known = e instanceof HttpError;
			if (!known) console.error(e);
			if (res.headersSent) {
				res.destroy();
				return;
			}
			if (!req.complete) res.setHeader("Connection", "close");
			res.statusCode = known ? e.status : 500;
			res.setHeader("Content-Type", "application/json; charset=utf-8");
			res.end(
				JSON.stringify(
					known
						? { ...e.extra, code: e.code, message: e.message }
						: { code: "internal", message: "サーバーでエラーが発生しました" },
				),
			);
		}
	});
	return { server, auth };
}
