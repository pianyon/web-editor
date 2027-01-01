import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import type { Server } from "node:http";
import { connect, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import type { Listen } from "./config.ts";
import { errno } from "./errors.ts";

const isLoopback = (host: string) =>
	host === "localhost" || host === "::1" || host.startsWith("127.");
const url = (host: string, port: number) =>
	`http://${isIPv6(host) ? `[${host}]` : host}:${port}`;

/** ほかの端末のブラウザに入力するURL。全インターフェースで待つときは、実際のアドレスを並べる */
export function accessUrls(
	host: string,
	port: number,
	interfaces = networkInterfaces(),
): string[] {
	if (host !== "0.0.0.0" && host !== "::") return [url(host, port)];
	return Object.entries(interfaces)
		.filter(([name]) => !/^(docker|br-|veth|virbr)/.test(name))
		.flatMap(([, addresses]) => addresses ?? [])
		.filter((a) => a.family === "IPv4" && !a.internal)
		.map((a) => url(a.address, port));
}

/** 異常終了で残ったソケットだけを片付ける。稼働中のものや通常のファイルは消さない */
async function clearStaleSocket(path: string) {
	try {
		if (!lstatSync(path).isSocket())
			throw new Error(`${path} はソケットではないため、使用できません`);
	} catch (e) {
		if (errno(e) === "ENOENT") return;
		throw e;
	}
	const alive = await new Promise<boolean>((ok) => {
		const c = connect(path, () => {
			c.destroy();
			ok(true);
		}).on("error", () => ok(false));
	});
	if (alive) throw new Error(`${path} は別のプロセスが使用中です`);
	unlinkSync(path);
}

/** 待ち受けを始め、画面に出す案内を返す */
export async function startListening(
	server: Server,
	listen: Listen,
): Promise<string[]> {
	if ("path" in listen) await clearStaleSocket(listen.path);
	await new Promise<void>((ok, ng) => {
		server.once("error", (e) => {
			const where =
				"path" in listen ? listen.path : url(listen.host, listen.port);
			const reason: Record<string, string> = {
				EADDRINUSE: "別のプログラムが使用中です",
				EADDRNOTAVAIL: "このマシンにないアドレスです",
				EACCES: "使用する権限がありません",
			};
			ng(
				new Error(
					`${where} で待ち受けできません: ${reason[errno(e) ?? ""] ?? e.message}`,
				),
			);
		});
		server.listen(listen, ok);
	});
	if ("path" in listen) {
		chmodSync(listen.path, 0o600);
		return [`unix:${listen.path}`];
	}
	const lines = accessUrls(listen.host, listen.port);
	if (!isLoopback(listen.host))
		lines.push(
			"注意: 通信は暗号化されません。信頼できるネットワークの中だけで使ってください。",
		);
	return lines;
}
