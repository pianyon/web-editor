import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { displayPath, loadConfig } from "../server/config.ts";
import { Files } from "../server/files.ts";
import { Paths } from "../server/paths.ts";

const base = mkdtempSync(join(tmpdir(), "web-editor-root-"));
after(() => rmSync(base, { recursive: true }));

test("ルートは引数、環境変数、既定値の順に決まる", () => {
	const home = homedir();
	assert.equal(loadConfig({}).root, join(home, "script"));
	assert.equal(
		loadConfig({ WEB_EDITOR_ROOT: "~/work" }).root,
		join(home, "work"),
	);
	assert.equal(
		loadConfig({ WEB_EDITOR_ROOT: "~/work" }, "/srv/code").root,
		"/srv/code",
	);
	assert.equal(loadConfig({ WEB_EDITOR_ROOT: "" }).root, join(home, "script"));
	assert.equal(loadConfig({ WEB_EDITOR_LISTEN: "8526" }).listen, "8526");
	assert.equal(displayPath(join(home, "work")), "~/work");
	assert.equal(displayPath(`${home}-other`), `${home}-other`);
});

test("存在しないルートは、分かるメッセージで起動を止める", async () => {
	const file = join(base, "file");
	writeFileSync(file, "");
	await assert.rejects(
		Paths.open(join(base, "none"), base),
		/編集対象のフォルダがありません/,
	);
	await assert.rejects(
		Paths.open(file, base),
		/編集対象のフォルダがありません/,
	);
});

test("データ用フォルダがルートの中にあっても触れない", async () => {
	const root = join(base, "home");
	const data = join(root, ".local/share/web-editor");
	mkdirSync(data, { recursive: true });
	writeFileSync(join(data, "auth.json"), "needle");
	writeFileSync(join(root, "ok.txt"), "needle");
	const files = new Files(await Paths.open(root, data), data);
	const rel = ".local/share/web-editor";

	await assert.rejects(files.read(`${rel}/auth.json`), { status: 403 });
	await assert.rejects(files.tree(rel), { status: 403 });
	await assert.rejects(files.create(`${rel}/sessions.json`, "file"), {
		status: 403,
	});
	await assert.rejects(files.rename(rel, "moved"), { status: 403 });
	await assert.rejects(files.rename(".local", "moved"), { status: 403 });
	await assert.rejects(files.trash(".local"), { status: 403 });
	assert.deepEqual(await files.list(), ["ok.txt"]);
	assert.deepEqual(
		(await files.search("needle", true)).files.map((f) => f.path),
		["ok.txt"],
	);
	assert.equal((await files.tree(".local/share"))[0].locked, true);
});

test("ルートが / でも範囲を正しく判定する", async () => {
	const paths = await Paths.open("/", base);
	const file = join(tmpdir(), "x").slice(1).split("/")[0];
	assert.equal((await paths.existing(file)).rel, file);
	await assert.rejects(paths.existing(base.slice(1)), { status: 403 });
});
