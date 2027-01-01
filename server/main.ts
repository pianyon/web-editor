import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startListening } from "./listen.ts";

try {
	const config = loadConfig(process.env, process.argv[2]);
	const { server, auth } = await createApp(config);
	console.log(`編集対象: ${config.root}`);
	if (!auth.configured)
		console.warn(
			"パスワードが未設定です。npm run password で設定してください。",
		);
	for (const line of await startListening(server, config.listen))
		console.log(line);

	for (const sig of ["SIGINT", "SIGTERM"] as const) {
		process.on(sig, () => {
			server.close(() => process.exit(0));
			server.closeIdleConnections();
			setTimeout(() => process.exit(0), 5000).unref();
		});
	}
} catch (e) {
	console.error(e instanceof Error ? e.message : e);
	process.exit(1);
}
