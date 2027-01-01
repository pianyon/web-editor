import {
	type Completion,
	type CompletionContext,
	type CompletionResult,
	type CompletionSource,
	snippetCompletion,
} from "@codemirror/autocomplete";
import { scopeCompletionSource } from "@codemirror/lang-javascript";
import { syntaxTree } from "@codemirror/language";
import type { Snippet } from "./api.ts";
import {
	expressionBefore,
	jsLang,
	type Lang,
	type Member,
	membersOf,
	pythonLang,
	selfMembers,
	type Table,
} from "./infer.ts";

export type Kind = "python" | "js" | "other";

const BROWSER_TYPES = [
	"Array",
	"String",
	"Number",
	"Boolean",
	"RegExp",
	"Date",
	"Map",
	"Set",
	"WeakMap",
	"Promise",
	"Error",
	"Response",
	"Request",
	"Headers",
	"URL",
	"URLSearchParams",
	"FormData",
	"Blob",
	"File",
	"FileReader",
	"AbortController",
	"HTMLElement",
	"HTMLInputElement",
	"HTMLCanvasElement",
	"CanvasRenderingContext2D",
	"NodeList",
	"Event",
	"MouseEvent",
	"KeyboardEvent",
	"PointerEvent",
	"WebSocket",
	"EventSource",
	"Worker",
	"XMLHttpRequest",
	"IntersectionObserver",
	"Uint8Array",
	"ArrayBuffer",
];

function browserTable(): Table {
	const table: Table = {};
	for (const type of BROWSER_TYPES) {
		const rows = new Map<string, Member>();
		let proto = (globalThis as any)[type]?.prototype;
		for (
			;
			proto && proto !== Object.prototype;
			proto = Object.getPrototypeOf(proto)
		) {
			for (const [name, d] of Object.entries(
				Object.getOwnPropertyDescriptors(proto),
			)) {
				if (
					name !== "constructor" &&
					!name.startsWith("_") &&
					!rows.has(name)
				) {
					rows.set(name, [
						name,
						typeof d.value === "function" ? "method" : "property",
					]);
				}
			}
		}
		table[type] = [...rows.values()];
	}
	return table;
}

const loaders: Record<"python" | "js", () => Promise<Lang>> = {
	python: async () =>
		pythonLang(
			(await import("./data/python.json")).default as unknown as Table,
		),
	js: async () =>
		jsLang({
			...((await import("./data/node.json")).default as unknown as Table),
			...browserTable(),
		}),
};
const loaded: Partial<Record<"python" | "js", Promise<Lang>>> = {};
function langOf(kind: "python" | "js") {
	return (loaded[kind] ??= loaders[kind]().catch((e) => {
		delete loaded[kind]; // 通信エラーなら、次の入力で読み直す
		throw e;
	}));
}

const option = ([label, type, detail]: Member, boost = 0): Completion => ({
	label,
	type,
	detail,
	boost,
	// 呼び出せるものは、括弧を補ってカーソルを中に置く
	apply:
		type === "function" || type === "method"
			? (view, _c, from, to) => {
					const called = view.state.sliceDoc(to, to + 1) === "(";
					view.dispatch({
						changes: { from, to, insert: called ? label : `${label}()` },
						selection: {
							anchor:
								from + label.length + (called ? 0 : detail === "()" ? 2 : 1),
						},
						userEvent: "input.complete",
					});
				}
			: undefined,
});

const inText = (ctx: CompletionContext) =>
	/String|Comment|RegExp|TemplateString/.test(
		syntaxTree(ctx.state).resolveInner(ctx.pos, -1).name,
	);

const memberSource =
	(kind: "python" | "js"): CompletionSource =>
	async (ctx) => {
		const dot = ctx.matchBefore(/\.[\w$]*/);
		if (!dot || inText(ctx)) return null;
		const doc = ctx.state.doc.toString();
		const expr = expressionBefore(
			doc.slice(Math.max(0, dot.from - 2000), dot.from).replace(/\?$/, ""),
		);
		if (!expr || /^\d+$/.test(expr)) return null;
		const lang = await langOf(kind);
		const result = (options: Completion[]): CompletionResult => ({
			from: dot.from + 1,
			options,
			validFor: /^[\w$]*$/,
		});
		if (expr === "self" || expr === "this")
			return result(selfMembers(doc, kind === "python").map((m) => option(m)));
		const found = membersOf(lang, doc, dot.from, expr);
		if (found) return result(found.map((m) => option(m)));
		// document. などの実在するオブジェクトは scopeCompletionSource に任せる
		if (
			kind === "js" &&
			/^[\w$.]+$/.test(expr) &&
			expr.split(".")[0] in globalThis
		)
			return null;

		// 型が分からなければ、文書内で "." の後に使われた名前と、よく使う型のメンバーを出す
		const rest = new Map<string, Completion>();
		for (const m of doc.matchAll(/\.([A-Za-z_$][\w$]+)/g)) {
			if (m.index !== dot.from)
				rest.set(m[1], { label: m[1], type: "property", boost: 1 });
		}
		for (const t of kind === "python"
			? ["builtins.str", "builtins.list", "builtins.dict"]
			: ["Array", "String", "Promise"]) {
			for (const m of lang.table[t] ?? [])
				if (!rest.has(m[0])) rest.set(m[0], option([m[0], m[1]], -20));
		}
		return result([...rest.values()]);
	};

/** from X import ... / import X の候補 */
const pythonImports: CompletionSource = async (ctx) => {
	const line = ctx.state.doc.lineAt(ctx.pos);
	const before = line.text.slice(0, ctx.pos - line.from);
	const from = /^\s*from\s+([\w.]+)\s+import\s+(?:.*,\s*|\(\s*)?(\w*)$/.exec(
		before,
	);
	const mod = /^\s*(?:from|import)\s+(?:.*,\s*)?([\w.]*)$/.exec(before);
	if (!from && !mod) return null;
	const { table } = await langOf("python");
	if (from) {
		const rows = table[from[1]];
		return rows
			? {
					from: ctx.pos - from[2].length,
					options: rows.map(([label, type]) => ({ label, type })),
					validFor: /^\w*$/,
				}
			: null;
	}
	const modules = Object.keys(table).filter(
		(k) =>
			table[k.split(".")[0]] &&
			!/\.[A-Z]/.test(k) &&
			!/^builtins\./.test(k) &&
			!table[k.slice(0, Math.max(0, k.lastIndexOf(".")))]?.some(
				(m) => m[0] === k.split(".").at(-1) && m[1] === "class",
			),
	);
	return {
		from: ctx.pos - mod![1].length,
		options: modules.map((label) => ({ label, type: "namespace" })),
		validFor: /^[\w.]*$/,
	};
};

const nodeImports: CompletionSource = async (ctx) => {
	const m = ctx.matchBefore(
		/(?:\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)['"][\w:/]*/,
	);
	if (!m) return null;
	const { table } = await langOf("js");
	const typed = /[\w:/]*$/.exec(m.text)![0];
	const options = Object.keys(table)
		.filter((k) => /^[a-z][\w/]*$/.test(k))
		.map((k) => ({ label: `node:${k}`, type: "namespace" }));
	return { from: ctx.pos - typed.length, options, validFor: /^[\w:/]*$/ };
};

const BUILTIN_SNIPPETS: Snippet[] = [
	{
		lang: "python",
		prefix: "main",
		body: 'def main():\n\t${pass}\n\n\nif __name__ == "__main__":\n\tmain()',
	},
	{
		lang: "python",
		prefix: "with open",
		body: 'with open(${path}, encoding="utf-8") as ${f}:\n\t${}',
	},
	{
		lang: "python",
		prefix: "try except",
		body: "try:\n\t${}\nexcept ${Exception} as e:\n\t${raise}",
	},
	{ lang: "js", prefix: "log", body: "console.log(${})" },
	{
		lang: "js",
		prefix: "arrow",
		body: "const ${name} = (${args}) => {\n\t${}\n}",
	},
	{
		lang: "js",
		prefix: "async function",
		body: "async function ${name}(${args}) {\n\t${}\n}",
	},
	{
		lang: "js",
		prefix: "try await",
		body: "try {\n\tconst ${res} = await ${}\n} catch (e) {\n\tconsole.error(e)\n}",
	},
];
let userSnippets: Snippet[] = [];
export const setSnippets = (s: Snippet[]) => {
	userSnippets = s;
};

const snippetSource =
	(kind: Kind): CompletionSource =>
	(ctx) => {
		const word = ctx.matchBefore(/[\w-]+/);
		if (
			!word ||
			inText(ctx) ||
			ctx.state.sliceDoc(word.from - 1, word.from) === "."
		)
			return null;
		return {
			from: word.from,
			options: [...BUILTIN_SNIPPETS, ...userSnippets]
				.filter((s) => s.lang === kind || s.lang === "all")
				.map((s) =>
					snippetCompletion(s.body, {
						label: s.prefix,
						type: "text",
						detail: "スニペット",
						boost: 2,
					}),
				),
		};
	};

/** 開いているすべてのタブに出てくる単語。識別子に絞り、定義由来の候補より下に置く */
const wordSource =
	(kind: Kind, docs: () => string[]): CompletionSource =>
	(ctx) => {
		const word = ctx.matchBefore(/[A-Za-z_$][\w$]*/);
		if (
			!word ||
			(word.to - word.from < 2 && !ctx.explicit) ||
			(kind !== "other" && inText(ctx))
		)
			return null;
		if (
			kind !== "other" &&
			ctx.state.sliceDoc(word.from - 1, word.from) === "."
		)
			return null;
		const typed = word.text;
		const first = typed[0].toLowerCase();
		const words = new Set<string>();
		for (const doc of docs()) {
			for (const m of doc.slice(0, 500_000).matchAll(/[A-Za-z_$][\w$]{2,}/g)) {
				if (m[0][0].toLowerCase() === first && m[0] !== typed) words.add(m[0]);
				if (words.size > 2000) break;
			}
		}
		return {
			from: word.from,
			options: [...words].map((label) => ({ label, boost: -50 })),
			validFor: /^[\w$]*$/,
		};
	};

export function completionSources(
	kind: Kind,
	docs: () => string[],
): CompletionSource[] {
	const common = [snippetSource(kind), wordSource(kind, docs)];
	if (kind === "python")
		return [memberSource("python"), pythonImports, ...common];
	if (kind === "js")
		return [
			memberSource("js"),
			nodeImports,
			scopeCompletionSource(globalThis),
			...common,
		];
	return common;
}
