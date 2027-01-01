import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, type NetworkInterfaceInfo, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadConfig, parseListen } from "../server/config.ts";
import { accessUrls, startListening } from "../server/listen.ts";

const base = mkdtempSync(join(tmpdir(), "web-editor-listen-"));
after(() => rmSync(base, { recursive: true }));

test("既定では、ほかの端末に公開しない", () => {
	assert.deepEqual(loadConfig({}).listen, { host: "127.0.0.1", port: 8526 });
	assert.deepEqual(parseListen("9000"), { host: "127.0.0.1", port: 9000 });
});

test("待ち受け先の書き方", () => {
	assert.deepEqual(parseListen("0.0.0.0:8526"), {
		host: "0.0.0.0",
		port: 8526,
	});
	assert.deepEqual(parseListen("[::]:8526"), { host: "::", port: 8526 });
	assert.deepEqual(parseListen("~/x.sock"), {
		path: join(homedir(), "x.sock"),
	});
	assert.deepEqual(parseListen("unix:/run/x.sock"), { path: "/run/x.sock" });
	for (const bad of ["0.0.0.0", "0", "99999", "host:", "a b:80", "x.sock"])
		assert.throws(() => parseListen(bad), /WEB_EDITOR_LISTEN が不正です/, bad);
});

test("案内するURLには、ほかの端末から届くアドレスだけを出す", () => {
	const ip = (address: string, family: "IPv4" | "IPv6", internal = false) =>
		({ address, family, internal }) as NetworkInterfaceInfo;
	const interfaces = {
		lo: [ip("127.0.0.1", "IPv4", true)],
		eth0: [ip("192.168.1.5", "IPv4"), ip("fe80::1", "IPv6")],
		docker0: [ip("172.17.0.1", "IPv4")],
	};
	assert.deepEqual(accessUrls("0.0.0.0", 8526, interfaces), [
		"http://192.168.1.5:8526",
	]);
	assert.deepEqual(accessUrls("::1", 8526), ["http://[::1]:8526"]);
});

test("使用中のポートは、理由を示して失敗する", async () => {
	const first = createServer();
	await new Promise<void>((ok) => first.listen(0, "127.0.0.1", ok));
	const { port } = first.address() as AddressInfo;
	await assert.rejects(
		startListening(createServer(), { host: "127.0.0.1", port }),
		/使用中/,
	);
	first.close();
});

test("Unixソケットは、本人だけが使え、通常のファイルや稼働中のものを消さない", async () => {
	const path = join(base, "http.sock");
	const server = createServer();
	assert.deepEqual(await startListening(server, { path }), [`unix:${path}`]);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	await assert.rejects(startListening(createServer(), { path }), /使用中/);
	assert.ok(existsSync(path));
	server.close();

	const file = join(base, "precious.txt");
	writeFileSync(file, "keep");
	await assert.rejects(
		startListening(createServer(), { path: file }),
		/ソケットではない/,
	);
	assert.equal(readFileSync(file, "utf8"), "keep");
});
