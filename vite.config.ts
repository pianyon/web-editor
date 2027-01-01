import { defineConfig } from "vite";

export default defineConfig({
	root: "web",
	build: {
		outDir: "../dist",
		emptyOutDir: true,
		target: "safari16",
		chunkSizeWarningLimit: 1500,
	},
	server: {
		host: "127.0.0.1",
		port: 5199,
		// APIがOriginとHostを照合するため、Hostは書き換えずに渡す
		proxy: {
			"/api": { target: "http://127.0.0.1:8526", changeOrigin: false },
		},
	},
});
