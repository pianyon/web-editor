import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../server/app.ts";
import { Auth } from "../server/auth.ts";
import { isDenied } from "../server/paths.ts";

const base = mkdtempSync(join(tmpdir(), "web-editor-"));
const root = join(base, "root");
const dataDir = join(base, "data");
const PW = "correct horse battery";
let origin = "";
let cookie = "";
let app: Awaited<ReturnType<typeof createApp>>;

async function call(
	method: string,
	path: string,
	body?: unknown,
	headers: Record<string, string> = {},
) {
	const res = await fetch(`${origin}/api/${path}`, {
		method,
		headers: {
			cookie,
			origin,
			...(body ? { "content-type": "application/json" } : {}),
			...headers,
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	return {
		status: res.status,
		headers: res.headers,
		json: (await res.json()) as any,
	};
}
const open = (path: string) =>
	call("GET", `file?path=${encodeURIComponent(path)}`);

before(async () => {
	mkdirSync(join(root, "sub/.git"), { recursive: true });
	mkdirSync(join(root, "env1"));
	writeFileSync(join(root, "env1/pyvenv.cfg"), "");
	writeFileSync(join(root, "env1/lib.py"), "needle");
	writeFileSync(join(root, "a.py"), "x = 1\n");
	writeFileSync(
		join(root, "sub/b.js"),
		"const needle = 1 // Needle $& needle\r\n",
	);
	writeFileSync(join(root, "insta_cookies.txt"), "needle");
	writeFileSync(join(root, ".env"), "needle");
	writeFileSync(join(root, "bin.dat"), Buffer.from([0, 1, 2]));
	writeFileSync(join(root, "sjis.txt"), Buffer.from([0x82, 0xa0]));
	writeFileSync(join(base, "outside.txt"), "outside");
	symlinkSync(join(base, "outside.txt"), join(root, "link.txt"));
	symlinkSync(join(root, ".env"), join(root, "innocent.txt"));
	symlinkSync(base, join(root, "updir"));
	app = await createApp({
		root,
		dataDir,
		distDir: join(base, "dist"),
	});
	await app.auth.setPassword(PW);
	await new Promise<void>((ok) => app.server.listen(0, "127.0.0.1", ok));
	origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(() => {
	app.server.close();
	app.server.closeAllConnections();
	rmSync(base, { recursive: true });
});

test("未ログインではどのAPIも使えない", async () => {
	for (const p of [
		"session",
		"tree",
		"file?path=a.py",
		"files",
		"search?q=x",
		"snippets",
	]) {
		assert.equal((await call("GET", p)).status, 401, p);
	}
	assert.equal(
		(await call("PUT", "file", { path: "a.py", content: "", baseHash: "" }))
			.status,
		401,
	);
});

test("ログインするとHttpOnlyのcookieが発行される", async () => {
	assert.equal(
		(await call("POST", "login", { password: "wrong password" })).status,
		401,
	);
	const r = await call("POST", "login", { password: PW });
	assert.equal(r.status, 200);
	const set = r.headers.get("set-cookie")!;
	assert.match(set, /HttpOnly; SameSite=Strict/);
	assert.doesNotMatch(set, /Secure/);
	cookie = set.split(";")[0];
	assert.equal((await call("GET", "session")).status, 200);
	assert.ok(
		!readFileSync(join(dataDir, "sessions.json"), "utf8").includes(
			cookie.split("=")[1],
		),
	);
});

test("ログイン前に大きなデータを受け付けない", async () => {
	const r = await call("POST", "login", { password: "x".repeat(20_000) });
	assert.equal(r.status, 413);
});

test("別オリジン（同一ホストの別ポートを含む）からの変更を拒否する", async () => {
	const b = { path: "evil.py", type: "file" };
	assert.equal(
		(await call("POST", "create", b, { origin: "http://127.0.0.1:1" })).status,
		403,
	);
	assert.equal(
		(await call("POST", "create", b, { origin: "null" })).status,
		403,
	);
	assert.equal(existsSync(join(root, "evil.py")), false);
});

test("ルートの外と機密ファイルには触れない", async () => {
	for (const p of [
		"../outside.txt",
		"/etc/passwd",
		"sub/../../outside.txt",
		"sub//b.js",
		"a\0b",
	]) {
		assert.equal((await open(p)).status, 400, p);
	}
	for (const p of [
		"link.txt",
		"updir/outside.txt",
		".env",
		"innocent.txt",
		"insta_cookies.txt",
		"sub/.git",
	]) {
		assert.equal((await open(p)).status, 403, p);
	}
	assert.equal(
		(await call("POST", "create", { path: "updir/new.txt", type: "file" }))
			.status,
		403,
	);
	assert.equal(
		(await call("POST", "rename", { from: ".env", to: "env.txt" })).status,
		403,
	);
	assert.equal((await call("POST", "trash", { path: "" })).status, 400);
});

test("機密判定はソースコードを巻き込まない", () => {
	const denied = [
		".env",
		".env.local",
		"prod.env",
		"x_cookies.txt",
		"a/secrets/b.py",
		"token.json",
		"my.pem",
	];
	const allowed = [
		"get_cookies.py",
		"njavdl.env.example",
		"tokenizer.json",
		"environment.py",
		"env.py",
		"secret.ts",
		"keyboard.js",
	];
	for (const p of denied) assert.ok(isDenied(p), p);
	for (const p of allowed) assert.ok(!isDenied(p), p);
});

test("保存は権限を保ち、古い内容からの上書きを拒否する", async () => {
	chmodSync(join(root, "a.py"), 0o755);
	const { json: f } = await open("a.py");
	const save = (content: string, baseHash: string) =>
		call("PUT", "file", { path: "a.py", content, baseHash });
	const saved = await save('x = "あ"\r\n', f.hash);
	assert.equal(saved.status, 200);
	assert.equal(readFileSync(join(root, "a.py"), "utf8"), 'x = "あ"\r\n');
	assert.equal(statSync(join(root, "a.py")).mode & 0o777, 0o755);
	const stale = await save("lost", f.hash);
	assert.equal(stale.status, 409);
	assert.equal(stale.json.hash, saved.json.hash);
	const both = await Promise.all(
		["1", "2"].map((c) => save(c, saved.json.hash)),
	);
	assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
	assert.ok(!readdirSync(root).some((n) => n.endsWith(".tmp")));
});

test("編集できない形式は理由を返す", async () => {
	assert.equal((await open("bin.dat")).json.code, "binary");
	assert.equal((await open("sjis.txt")).json.code, "encoding");
});

test("検索は機密と仮想環境を除き、置換は文字どおりに行う", async () => {
	const { json } = await call("GET", "search?q=needle");
	assert.deepEqual(
		json.files.map((f: any) => f.path),
		["sub/b.js"],
	);
	assert.equal(json.files[0].matches.length, 3);
	const targets = [
		{ path: "sub/b.js", hash: json.files[0].hash },
		{ path: "a.py", hash: "old" },
	];
	const r = await call("POST", "replace", {
		query: "needle",
		replacement: "$&",
		caseSensitive: true,
		targets,
	});
	assert.deepEqual(r.json.changed, ["sub/b.js"]);
	assert.equal(r.json.failed.length, 1);
	assert.equal(
		readFileSync(join(root, "sub/b.js"), "utf8"),
		"const $& = 1 // Needle $& $&\r\n",
	);
});

test("一致の多いファイルがあっても、ほかのファイルの結果が出る", async () => {
	writeFileSync(join(root, "a_big.txt"), "common\n".repeat(1000));
	writeFileSync(join(root, "z_small.txt"), "common\n".repeat(100));
	const { json } = await call("GET", "search?q=common");
	const counts = Object.fromEntries(
		json.files.map((f: any) => [f.path, f.matches.length]),
	);
	assert.deepEqual(counts, { "a_big.txt": 100, "z_small.txt": 100 });
	assert.equal(json.truncated, true);
	rmSync(join(root, "a_big.txt"));
	assert.equal(
		(await call("GET", "search?q=common")).json.truncated,
		false,
		"ちょうど上限の件数は打ち切りではない",
	);
});

test("作成・改名・削除は既存のものを壊さない", async () => {
	const create = () =>
		call("POST", "create", { path: "sub/new.py", type: "file" });
	const rename = (from: string, to: string) =>
		call("POST", "rename", { from, to });
	assert.equal((await create()).status, 200);
	assert.equal((await create()).status, 409);
	assert.equal((await rename("sub/new.py", "a.py")).status, 409);
	assert.equal((await rename("sub", "sub/x")).status, 400);
	assert.equal((await rename("sub/new.py", "moved.py")).status, 200);
	const t = await call("POST", "trash", { path: "moved.py" });
	assert.ok(existsSync(t.json.trashed) && !existsSync(join(root, "moved.py")));
});

test("スニペットは検証して保存する", async () => {
	const snippets = [
		{ lang: "python", prefix: "main", body: "def main():\n    ${}" },
	];
	assert.equal((await call("PUT", "snippets", { snippets })).status, 200);
	assert.deepEqual((await call("GET", "snippets")).json, snippets);
	assert.equal(
		(await call("PUT", "snippets", { snippets: [{ prefix: 1 }] })).status,
		400,
	);
});

test("失敗が続くと待たせ、並列の試行でも回避できない", async () => {
	let now = 1_000_000;
	const auth = new Auth(join(base, "throttle"), () => now);
	await auth.setPassword(PW);
	const codes = await Promise.all(
		Array.from({ length: 7 }, () => auth.login("bad").catch((e) => e.status)),
	);
	assert.deepEqual(codes, [401, 401, 401, 401, 401, 429, 429]);
	await assert.rejects(auth.login(PW), { status: 429 });
	now += 31_000;
	const token = await auth.login(PW);
	assert.ok(auth.check(token));
	await auth.setPassword("another password");
	assert.equal(auth.check(token), false);
});

test("ログアウトでセッションが失効する", async () => {
	assert.equal((await call("POST", "logout")).status, 200);
	assert.equal((await call("GET", "session")).status, 401);
});
