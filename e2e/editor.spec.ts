import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { createApp } from "../server/app.ts";

const PW = "correct horse battery";

const test = base.extend<{ root: string; url: string }>({
	root: async ({}, use) => {
		const dir = mkdtempSync(join(tmpdir(), "web-editor-e2e-"));
		mkdirSync(join(dir, "root/lib"), { recursive: true });
		writeFileSync(
			join(dir, "root/app.py"),
			'import os\nfrom pathlib import Path\n\n\ndef greet(name):\n    return f"hi {name}"\n',
		);
		writeFileSync(
			join(dir, "root/lib/util.js"),
			"import fs from 'node:fs'\r\n\r\nexport const greet = (n) => `hi ${n}`\r\n",
		);
		writeFileSync(join(dir, "root/x_cookies.txt"), "hidden");
		await use(join(dir, "root"));
		rmSync(dir, { recursive: true });
	},
	url: async ({ root }, use) => {
		const { server, auth } = await createApp({
			root,
			dataDir: join(root, "../data"),
			distDir: resolve(import.meta.dirname, "../dist"),
			listen: "0",
		});
		await auth.setPassword(PW);
		await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
		await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		server.close();
		server.closeAllConnections();
	},
});

const errors: string[] = [];
test.beforeEach(async ({ page, url }) => {
	errors.length = 0;
	page.on("pageerror", (e) => errors.push(String(e)));
	page.on("console", (m) => {
		if (
			m.type() === "error" &&
			!/status of (401|409|404)|ERR_INTERNET_DISCONNECTED/.test(m.text())
		)
			errors.push(m.text());
	});
	await page.goto(url);
	await page.getByLabel("パスワード").fill(PW);
	await page.getByRole("button", { name: "ログイン" }).click();
	await expect(page.locator("#app.ready")).toBeVisible();
});
test.afterEach(() => expect(errors).toEqual([]));

const code = (page: Page) => page.locator(".cm-content");
async function open(page: Page, name: string) {
	await page.keyboard.press("Control+p");
	await page.getByLabel("ファイル名").fill(name);
	await page.keyboard.press("Enter");
	await expect(page.locator(".tab.current")).toContainText(
		name.split("/").at(-1)!,
	);
}
async function toEnd(page: Page) {
	await code(page).click();
	await page.keyboard.press("Control+End");
}
const suggestion = (page: Page, label: string) =>
	page.locator(".cm-tooltip-autocomplete li").filter({
		has: page.locator(".cm-completionLabel", {
			hasText: new RegExp(`^${label}$`),
		}),
	});

test("一覧から開いて編集し、保存する", async ({ page, root }, info) => {
	if (info.project.name === "iphone")
		await page.getByRole("button", { name: "一覧から選ぶ" }).click();
	await expect(
		page.getByRole("button", { name: "x_cookies.txt", exact: true }),
	).toBeDisabled();
	await page.getByRole("button", { name: "app.py", exact: true }).click();
	await toEnd(page);
	await page.keyboard.type("x = 1");
	await expect(page.locator(".dot")).toBeVisible();
	await page.getByRole("button", { name: "保存", exact: true }).click();
	await expect(page.locator(".toast")).toHaveText("保存しました");
	expect(readFileSync(join(root, "app.py"), "utf8")).toMatch(
		/hi \{name\}"\nx = 1$/,
	);
});

test("Pythonの補完とオートインデント", async ({ page }) => {
	await open(page, "app.py");
	await toEnd(page);
	await page.keyboard.type('p = Path("a")\np.read_t');
	await suggestion(page, "read_text").click();
	await expect(code(page)).toContainText("p.read_text()");
	await page.keyboard.press("Control+End");
	await page.keyboard.type("\ndef f(a):\nos.path.");
	await expect(suggestion(page, "basename")).toBeVisible();
	const last = await page.locator(".cm-line").last().textContent();
	expect(last).toBe("    os.path.");
});

test("JavaScriptの補完と、CRLFを保った保存", async ({ page, root }) => {
	await open(page, "util.js");
	await toEnd(page);
	await page.keyboard.type("fs.readFileS");
	await suggestion(page, "readFileSync").click();
	await page.keyboard.press("Control+End");
	await page.keyboard.type("\ndocument.querySel");
	await expect(suggestion(page, "querySelector")).toBeVisible();
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+s");
	await expect(page.locator(".toast")).toHaveText("保存しました");
	const saved = readFileSync(join(root, "lib/util.js"), "utf8");
	expect(saved).toContain("fs.readFileSync()\r\ndocument.querySel");
	expect(saved).not.toMatch(/[^\r]\n/);
});

test("補助キーは入力欄のフォーカスを保つ", async ({ page }) => {
	await open(page, "app.py");
	await toEnd(page);
	const bar = page.getByRole("toolbar", { name: "補助キー" });
	await page.keyboard.type("print");
	await bar.getByRole("button", { name: "(", exact: true }).tap();
	await expect(page.locator(".cm-line").last()).toHaveText("print()");
	await expect(code(page)).toBeFocused();
	await bar.getByRole("button", { name: "右へ" }).tap();
	await bar
		.getByRole("button", { name: "選択モード（矢印で範囲を広げる）" })
		.tap();
	await bar.getByRole("button", { name: "左へ" }).tap();
	await expect(page.locator(".status")).toContainText("1文字選択");
	await expect(code(page)).toBeFocused();
});

test("未保存の編集は再読み込み後に復元される", async ({ page, root }) => {
	await open(page, "app.py");
	await toEnd(page);
	await page.keyboard.type("draft = True");
	await page.waitForTimeout(600);
	page.on("dialog", (d) => void d.accept());
	await page.reload();
	await expect(code(page)).toContainText("draft = True");
	await expect(page.locator(".dot")).toBeVisible();
	expect(readFileSync(join(root, "app.py"), "utf8")).not.toContain("draft");
});

test("切断中の保存は内容を失わず、復帰後に保存できる", async ({
	page,
	context,
	root,
}) => {
	await open(page, "app.py");
	await toEnd(page);
	await context.setOffline(true);
	await page.keyboard.type("offline = 1");
	await page.keyboard.press("Control+s");
	await expect(page.locator(".toast")).toContainText("端末に残しています");
	await context.setOffline(false);
	await page.keyboard.press("Control+s");
	await expect(page.locator(".toast")).toHaveText("保存しました");
	expect(readFileSync(join(root, "app.py"), "utf8")).toContain("offline = 1");
});

test("別の場所で変更されたファイルを黙って上書きしない", async ({
	page,
	root,
}) => {
	await open(page, "app.py");
	await toEnd(page);
	await page.keyboard.type("mine = 1");
	writeFileSync(join(root, "app.py"), "theirs = 1\n");
	await page.keyboard.press("Control+s");
	await page.getByRole("button", { name: /サーバーの内容を読み込む/ }).click();
	await expect(code(page)).toContainText("theirs = 1");
	expect(readFileSync(join(root, "app.py"), "utf8")).toBe("theirs = 1\n");
	await code(page).click();
	await page.keyboard.press("Control+z");
	await expect(code(page)).toContainText("mine = 1");
	await page.keyboard.press("Control+s");
	await expect(page.locator(".toast")).toHaveText("保存しました");
	expect(readFileSync(join(root, "app.py"), "utf8")).toContain("mine = 1");
});

test("横断検索と置換", async ({ page, root }) => {
	await open(page, "app.py");
	await page.keyboard.press("Control+Shift+f");
	await page.getByLabel("検索語").fill("greet");
	await page.keyboard.press("Enter");
	await expect(page.locator(".summary")).toHaveText("2ファイル、2件");
	await page.getByLabel("置換後の文字列").fill("hello");
	await page.getByRole("button", { name: "すべて置換" }).click();
	await page.getByRole("button", { name: "置換する" }).click();
	await expect(page.locator(".toast")).toHaveText("2ファイルを置換しました");
	await expect(code(page)).toContainText("def hello");
	expect(readFileSync(join(root, "lib/util.js"), "utf8")).toContain(
		"const hello = (n)",
	);
});

test("整形（Python / JavaScript）と構文エラーの表示", async ({ page }) => {
	await open(page, "app.py");
	await toEnd(page);
	await page.keyboard.type("x   =  1");
	await page.keyboard.press("Shift+Alt+f");
	await expect(page.locator(".toast")).toHaveText("整形しました");
	await expect(code(page)).toContainText("x = 1");
	await open(page, "util.js");
	await toEnd(page);
	await page.keyboard.type("const  a  =  1");
	await page.keyboard.press("Shift+Alt+f");
	await expect(code(page)).toContainText("const a = 1");
	await toEnd(page);
	await page.keyboard.type("const = = 1");
	await expect(page.locator(".status .errors")).toBeVisible();
});

test("作成、改名、削除", async ({ page, root }, info) => {
	const drawer = async () => {
		if (
			info.project.name === "iphone" &&
			!(await page.locator("#app.drawer").count())
		)
			await page.getByRole("button", { name: "ファイル一覧" }).click();
	};
	await drawer();
	await page.getByRole("button", { name: "新しいファイル" }).click();
	await page.getByLabel(/からのファイルのパス/).fill("lib/new.ts");
	await page.keyboard.press("Enter");
	await expect(page.locator(".status")).toContainText("TypeScript");
	await drawer();
	await page.getByRole("button", { name: "new.ts の操作" }).click();
	await page.getByRole("button", { name: "名前の変更・移動" }).click();
	await page.getByLabel("新しいパス").fill("moved.py");
	await page.keyboard.press("Enter");
	await expect(page.locator(".status")).toContainText("Python");
	expect(existsSync(join(root, "moved.py"))).toBe(true);
	await drawer();
	await page.getByRole("button", { name: "moved.py の操作" }).click();
	await page.getByRole("button", { name: /^削除/ }).click();
	await page.getByRole("button", { name: "削除する" }).click();
	await expect(page.locator(".tab")).toHaveCount(0);
	expect(existsSync(join(root, "moved.py"))).toBe(false);
});

test("スニペットを登録して使う", async ({ page }) => {
	await open(page, "app.py");
	await page.getByRole("button", { name: "メニュー" }).click();
	await page.getByRole("button", { name: "スニペット" }).click();
	await page.getByRole("button", { name: "＋ 新しく作る" }).click();
	await page.getByLabel("呼び出す名前（空白なし）").fill("zzhello");
	await page.getByLabel(/^内容/).fill('print("hello ${who}")');
	await page.getByRole("button", { name: "保存", exact: true }).last().click();
	await page.getByRole("button", { name: "キャンセル" }).click();
	await toEnd(page);
	await page.keyboard.type("zzh");
	await suggestion(page, "zzhello").click();
	await expect(page.locator(".cm-line").last()).toHaveText(
		'print("hello who")',
	);
});

test("ルートを切り替えても、下書きとタブが混ざらない", async ({ page }) => {
	await open(page, "app.py");
	await toEnd(page);
	await page.keyboard.type("draft = True");
	await page.waitForTimeout(600);
	page.on("dialog", (d) => void d.accept());
	await page.route("**/api/session", (r) =>
		r.fulfill({ json: { root: "/srv/other" } }),
	);
	await page.reload();
	await expect(page.locator("#app.ready")).toBeVisible();
	await expect(page.locator(".pane-tools strong")).toHaveText("/srv/other");
	await expect(page.locator(".tab")).toHaveCount(0);
	await page.unroute("**/api/session");
	await page.reload();
	await expect(code(page)).toContainText("draft = True");
});

test("ログアウトすると下書きも消える", async ({ page }) => {
	await open(page, "app.py");
	await page.getByRole("button", { name: "メニュー" }).click();
	await page.getByRole("button", { name: "ログアウト" }).click();
	await expect(page.getByLabel("パスワード")).toBeVisible();
	await expect(page.locator(".tab")).toHaveCount(0);
});
