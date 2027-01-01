import { defineConfig } from "@playwright/test";

// WebKitはこのマシンに依存ライブラリがないため、Chromiumで画面サイズとタッチ操作だけを再現する
export default defineConfig({
	testDir: "e2e",
	workers: 1,
	timeout: 30_000,
	use: { locale: 'ja-JP', launchOptions: { executablePath: process.env.CHROMIUM_PATH }, trace: "retain-on-failure" },
	projects: [
		{
			name: "iphone",
			use: {
				viewport: { width: 390, height: 664 },
				hasTouch: true,
				isMobile: true,
				deviceScaleFactor: 2,
			},
		},
		{
			name: "ipad",
			use: {
				viewport: { width: 1180, height: 820 },
				hasTouch: true,
				isMobile: true,
				deviceScaleFactor: 2,
			},
		},
	],
});
