import { chmodSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { errno } from "./errors.ts";

const config = loadConfig(process.env, process.argv[2]);
const { server, auth } = await createApp(config).catch((e) => {
	console.error(e instanceof Error ? e.message : e);
	process.exit(1);
});
console.log(`編集対象: ${config.root}`);
if (!auth.configured)
	console.warn("パスワードが未設定です。npm run password で設定してください。");

if (/^\d+$/.test(config.listen)) {
	server.listen(Number(config.listen), "127.0.0.1", () =>
		console.log(`http://127.0.0.1:${config.listen}`),
	);
} else {
	// 異常終了で残ったソケットだけを片付け、稼働中のものは奪わない
	const alive = await new Promise<boolean>((ok) => {
		const c = connect(config.listen, () => {
			c.destroy();
			ok(true);
		}).on("error", () => ok(false));
	});
	if (alive) {
		console.error(`${config.listen} は別のプロセスが使用中です`);
		process.exit(1);
	}
	try {
		unlinkSync(config.listen);
	} catch (e) {
		if (errno(e) !== "ENOENT") throw e;
	}
	server.listen(config.listen, () => {
		chmodSync(config.listen, 0o600);
		console.log(`unix:${config.listen}`);
	});
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
	process.on(sig, () => {
		server.close(() => process.exit(0));
		server.closeIdleConnections();
		setTimeout(() => process.exit(0), 5000).unref();
	});
}
