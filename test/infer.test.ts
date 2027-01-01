import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	expressionBefore,
	jsLang,
	type Lang,
	membersOf,
	pythonLang,
	selfMembers,
	type Table,
} from "../web/src/infer.ts";

const load = (n: string) =>
	JSON.parse(
		readFileSync(new URL(`../web/src/data/${n}.json`, import.meta.url), "utf8"),
	) as Table;
const builtin = (...names: string[]): Table =>
	Object.fromEntries(
		names.map((n) => [
			n,
			Object.getOwnPropertyNames((globalThis as any)[n].prototype).map(
				(m) => [m, "method"] as [string, string],
			),
		]),
	);
const py = pythonLang(load("python"));
const js = jsLang({
	...load("node"),
	...builtin("Array", "String", "Map", "Promise", "Response", "RegExp", "Date"),
});

/** 末尾の "." の位置で補完したときの候補名 */
function at(lang: Lang, src: string) {
	const text = src.slice(0, -1);
	const expr = expressionBefore(text);
	return membersOf(lang, src, text.length, expr)?.map((m) => m[0]) ?? null;
}
const has = (lang: Lang, src: string, name: string) =>
	assert.ok(at(lang, src)?.includes(name), `${src} → ${name}`);

test("式の切り出し", () => {
	assert.equal(expressionBefore('x = foo(a, "b)").bar'), 'foo(a, "b)").bar');
	assert.equal(expressionBefore("if (a?.b"), "a?.b");
	assert.equal(expressionBefore('print("x"'), '"x"');
	assert.equal(expressionBefore("y = "), "");
	assert.equal(expressionBefore(")"), ")");
});

test("Python: importと別名", () => {
	has(py, "import os\nos.", "listdir");
	has(py, "import os\nos.path.", "join");
	has(py, "import subprocess as sp\nsp.", "run");
	has(py, "from os import path as p\np.", "basename");
	has(py, "from pathlib import (\n  Path,\n  PurePath,\n)\nPath.", "cwd");
});

test("Python: 変数の型", () => {
	has(py, 'from pathlib import Path\np = Path("a") / "b"\np.', "read_text");
	has(py, 'from pathlib import Path\nPath("a").parent.', "glob");
	has(py, 'import re\nm = re.compile(r"a").search(s)\nm.', "groupdict");
	has(py, 'with open("a(.txt") as f:\n    f.', "readlines");
	has(py, 's = "a,b"\nparts = s.strip().split(",")\nparts.', "append");
	has(
		py,
		"from datetime import datetime\nnow = datetime.now()\nnow.",
		"strftime",
	);
	has(py, 'import subprocess\nr = subprocess.run(["ls"])\nr.', "returncode");
	has(py, "def f(a, d: dict):\n    d.", "items");
	has(py, "x = []\nx = {}\nx.", "setdefault");
	assert.equal(at(py, "x = unknown()\nx."), null);
	assert.equal(at(py, "x = x\nx."), null);
});

test("JavaScript: importとrequire", () => {
	has(js, `import fs from 'node:fs'\nfs.`, "readFileSync");
	has(js, `import * as path from "path"\npath.`, "join");
	has(js, `const { promises: p, Stats } = require('fs')\nStats.`, "isFile");
	has(
		js,
		`const cp = require('child_process')\nconst c = cp.spawn('ls')\nc.`,
		"kill",
	);
});

test("JavaScript / TypeScript: 変数の型", () => {
	has(js, "const a = [1, 2].map(x => x)\na.", "filter");
	has(js, "const s = `x`.trim();\ns.", "padStart");
	has(js, 'const r = await fetch("/a")\nr.', "json");
	has(js, "const m = new Map()\nm.", "set");
	has(js, "function f(s: string, n: number[]) {\n  n.", "push");
	has(js, "const n: string = x\nn.", "split");
	has(
		js,
		'import fs from "fs"\nconst $s = fs.statSync(p)\n$s?.'.replace("?.", "."),
		"isDirectory",
	);
	assert.equal(at(js, "const q = foo()\nq."), null);
});

test("self / this", () => {
	const names = (s: string, p: boolean) =>
		selfMembers(s, p)
			.map((m) => m[0])
			.sort();
	assert.deepEqual(
		names("class A:\n    def go(self):\n        self.x = 1\n", true),
		["go", "x"],
	);
	assert.deepEqual(
		names("class A {\n  go(a) {\n    if (a) { this.x = 1 }\n  }\n}", false),
		["go", "x"],
	);
});
