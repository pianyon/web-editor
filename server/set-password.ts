import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { Auth } from "./auth.ts";
import { loadConfig } from "./config.ts";

const silent = new Writable({ write: (_chunk, _enc, done) => done() });
const rl = createInterface({
	input: process.stdin,
	output: silent,
	terminal: process.stdin.isTTY,
});
rl.on("SIGINT", () => process.exit(130));
const lines = rl[Symbol.asyncIterator]();

async function ask(label: string) {
	process.stdout.write(label);
	const { value } = await lines.next();
	process.stdout.write("\n");
	return String(value ?? "");
}

try {
	const first = await ask(
		"新しいパスワード（10文字以上、入力は表示されません）: ",
	);
	if (first !== (await ask("もう一度: ")))
		throw new Error("2回の入力が一致しません");
	await new Auth(loadConfig().dataDir).setPassword(first);
	console.log("設定しました。以前のログインはすべて無効になります。");
} catch (e) {
	console.error((e as Error).message);
	process.exitCode = 1;
} finally {
	rl.close();
}
