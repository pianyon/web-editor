import type { Plugin } from "prettier";

const plugin = (m: unknown) =>
	((m as { default?: unknown }).default ?? m) as Plugin;
const babel = async () => [
	plugin(await import("prettier/plugins/babel")),
	plugin(await import("prettier/plugins/estree")),
];
const ts = async () => [
	plugin(await import("prettier/plugins/typescript")),
	plugin(await import("prettier/plugins/estree")),
];
const css = async () => [plugin(await import("prettier/plugins/postcss"))];
const markdown = async () => [
	plugin(await import("prettier/plugins/markdown")),
];
const yaml = async () => [plugin(await import("prettier/plugins/yaml"))];
const html = async () => [
	plugin(await import("prettier/plugins/html")),
	...(await babel()),
	...(await css()),
];

const PRETTIER: Record<
	string,
	[parser: string, plugins: () => Promise<Plugin[]>]
> = {
	js: ["babel", babel],
	mjs: ["babel", babel],
	cjs: ["babel", babel],
	jsx: ["babel", babel],
	json: ["json", babel],
	ts: ["typescript", ts],
	mts: ["typescript", ts],
	cts: ["typescript", ts],
	tsx: ["typescript", ts],
	css: ["css", css],
	scss: ["scss", css],
	less: ["less", css],
	html: ["html", html],
	vue: ["vue", html],
	md: ["markdown", markdown],
	yaml: ["yaml", yaml],
	yml: ["yaml", yaml],
};

/** 対応していない種類なら null */
export async function format(
	path: string,
	source: string,
	indent: string,
): Promise<string | null> {
	const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
	if (ext === "py" || ext === "pyi") {
		const ruff = await import("@wasm-fmt/ruff_fmt/vite");
		await ruff.default();
		return ruff.format(source, path);
	}
	const entry = PRETTIER[ext];
	if (!entry) return null;
	const [prettier, plugins] = await Promise.all([
		import("prettier/standalone"),
		entry[1](),
	]);
	// そのファイルの書き方になるべく合わせ、整形だけで差分が広がらないようにする
	const isJs = entry[1] === babel || entry[1] === ts;
	const semi =
		!isJs ||
		(source.match(/;[ \t]*$/gm)?.length ?? 0) * 4 > source.split("\n").length;
	const singleQuote =
		isJs &&
		(source.match(/'/g)?.length ?? 0) > (source.match(/"/g)?.length ?? 0);
	return prettier.format(source, {
		parser: entry[0],
		plugins,
		semi,
		singleQuote,
		useTabs: indent === "\t",
		tabWidth: indent === "\t" ? 2 : indent.length,
		printWidth: 100,
	});
}
