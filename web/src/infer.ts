/**
 * ブラウザ内だけで行う、メンバー補完のための簡易な型推論。
 * 型は "os.path" や "pathlib.Path" のような、定義表のキーで表す。クラスとそのインスタンスは区別しない。
 */
export type Member = [name: string, kind: string, signature?: string];
export type Table = Record<string, Member[]>;

export interface Lang {
	table: Table;
	/** 呼び出し結果の型。キーは "module.func" か "Type.method" */
	returns: Record<string, string>;
	aliases(doc: string): Map<string, string>;
	literal(src: string): { type: string; length: number } | null;
	/** 変数の値か型注釈を、カーソルより前から探す */
	binding(
		before: string,
		name: string,
	): { value?: string; type?: string } | null;
	/** 素の名前を表のキーにする（組み込み型など） */
	global(name: string): string | null;
}

const CLOSE: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const QUOTES = "\"'`";

/** 末尾の "." の直前にある式を取り出す。例: `x = foo(a).bar.` → `foo(a).bar` */
export function expressionBefore(text: string): string {
	let i = text.length;
	const atom = () => {
		const c = text[i - 1];
		if (c && QUOTES.includes(c)) {
			const open = text.lastIndexOf(c, i - 2);
			if (open < 0) return false;
			i = open;
			return true;
		}
		let called = false;
		while (i > 0 && CLOSE[text[i - 1]]) {
			const stack: string[] = [];
			do {
				const ch = text[--i];
				if (CLOSE[ch]) stack.push(CLOSE[ch]);
				else if (QUOTES.includes(ch)) {
					const open = text.lastIndexOf(ch, i - 1);
					if (open < 0) return false;
					i = open;
				} else if (ch === stack.at(-1)) stack.pop();
			} while (stack.length && i > 0);
			if (stack.length) return false;
			called = true;
		}
		const word = /[\w$]+$/.exec(text.slice(Math.max(0, i - 100), i));
		if (word) i -= word[0].length;
		return called || !!word;
	};
	const end = i;
	while (atom()) {
		if (text[i - 1] !== ".") break;
		i -= text[i - 2] === "?" ? 2 : 1;
	}
	return text.slice(i, end);
}

function skipGroup(src: string, at: number): number {
	let depth = 0;
	for (let i = at; i < src.length; i++) {
		const c = src[i];
		if (QUOTES.includes(c)) {
			const close = src.indexOf(c, i + 1);
			if (close < 0) return src.length;
			i = close;
		} else if ("([{".includes(c)) depth++;
		else if (")]}".includes(c) && --depth === 0) return i + 1;
	}
	return src.length;
}

export function typeOf(
	lang: Lang,
	expr: string,
	before: string,
	aliases: Map<string, string>,
	depth = 0,
): string | null {
	if (depth > 4) return null;
	const src = expr
		.trim()
		.replace(/^(?:(?:await|new)\s+)+/, "")
		.replaceAll("?.", ".");
	let type: string | null;
	let i: number;
	const lit = lang.literal(src);
	if (lit) {
		type = lit.type;
		i = lit.length;
	} else {
		const head = /^[A-Za-z_$][\w$]*/.exec(src)?.[0];
		if (!head) return null;
		i = head.length;
		const bound = lang.binding(before, head);
		if (bound?.type) type = typeOf(lang, bound.type, "", aliases, depth + 1);
		else if (bound?.value)
			type = typeOf(lang, bound.value, before, aliases, depth + 1);
		else type = aliases.get(head) ?? lang.global(head);
	}
	while (type && i < src.length) {
		if (src[i] === "(") {
			i = skipGroup(src, i);
			const ret: string | undefined = lang.returns[type];
			type = ret ?? (isClass(type) && lang.table[type] ? type : null);
		} else if (src[i] === ".") {
			const name = /^[\w$]+/.exec(src.slice(i + 1))?.[0];
			if (!name) return null;
			type = `${type}.${name}`;
			i += name.length + 1;
		} else if (src[i] === "[") {
			return null; // 要素の型までは追わない
		} else break; // 演算子やコメント。左辺の型をそのまま使う
	}
	return type;
}

const isClass = (type: string) =>
	!/^[a-z_]\w*$/.test(type) || type.startsWith("builtins.");

const last = (before: string, re: RegExp) => [...before.matchAll(re)].at(-1);
const escape = (s: string) => s.replace(/\$/g, "\\$");

const PY_BUILTIN_CALLS: Record<string, string> = {
	input: "str",
	repr: "str",
	chr: "str",
	hex: "str",
	bin: "str",
	format: "str",
	sorted: "list",
	dir: "list",
	vars: "dict",
	len: "int",
	ord: "int",
	hash: "int",
	sum: "int",
	iter: "list",
};
const PY_RETURNS: Record<string, string> = {
	"builtins.open": "io.TextIOWrapper",
	"io.TextIOWrapper.read": "builtins.str",
	"io.TextIOWrapper.readline": "builtins.str",
	"io.TextIOWrapper.readlines": "builtins.list",
	"builtins.str.split": "builtins.list",
	"builtins.str.splitlines": "builtins.list",
	"builtins.str.encode": "builtins.bytes",
	"builtins.bytes.decode": "builtins.str",
	"builtins.dict.copy": "builtins.dict",
	"builtins.list.copy": "builtins.list",
	"os.getcwd": "builtins.str",
	"os.listdir": "builtins.list",
	"os.getenv": "builtins.str",
	"re.compile": "re.Pattern",
	"re.match": "re.Match",
	"re.search": "re.Match",
	"re.fullmatch": "re.Match",
	"re.findall": "builtins.list",
	"re.split": "builtins.list",
	"re.sub": "builtins.str",
	"re.Pattern.match": "re.Match",
	"re.Pattern.search": "re.Match",
	"re.Pattern.fullmatch": "re.Match",
	"re.Pattern.findall": "builtins.list",
	"re.Pattern.sub": "builtins.str",
	"re.Pattern.split": "builtins.list",
	"re.Match.group": "builtins.str",
	"re.Match.groupdict": "builtins.dict",
	"re.Match.groups": "builtins.tuple",
	"subprocess.run": "subprocess.CompletedProcess",
	"subprocess.check_output": "builtins.bytes",
	"sqlite3.connect": "sqlite3.Connection",
	"sqlite3.Connection.cursor": "sqlite3.Cursor",
	"sqlite3.Connection.execute": "sqlite3.Cursor",
	"sqlite3.Cursor.execute": "sqlite3.Cursor",
	"sqlite3.Cursor.fetchall": "builtins.list",
	"logging.getLogger": "logging.Logger",
	"argparse.ArgumentParser.parse_args": "argparse.Namespace",
	"json.load": "builtins.dict",
	"json.loads": "builtins.dict",
	"json.dumps": "builtins.str",
	"datetime.datetime.now": "datetime.datetime",
	"datetime.datetime.utcnow": "datetime.datetime",
	"datetime.datetime.today": "datetime.datetime",
	"datetime.datetime.strptime": "datetime.datetime",
	"datetime.datetime.fromisoformat": "datetime.datetime",
	"datetime.datetime.fromtimestamp": "datetime.datetime",
	"datetime.datetime.replace": "datetime.datetime",
	"datetime.datetime.astimezone": "datetime.datetime",
	"datetime.datetime.date": "datetime.date",
	"datetime.date.today": "datetime.date",
	"datetime.datetime.strftime": "builtins.str",
	"datetime.datetime.isoformat": "builtins.str",
	"pathlib.Path.cwd": "pathlib.Path",
	"pathlib.Path.home": "pathlib.Path",
	"pathlib.Path.resolve": "pathlib.Path",
	"pathlib.Path.absolute": "pathlib.Path",
	"pathlib.Path.expanduser": "pathlib.Path",
	"pathlib.Path.with_suffix": "pathlib.Path",
	"pathlib.Path.with_name": "pathlib.Path",
	"pathlib.Path.joinpath": "pathlib.Path",
	"pathlib.Path.read_text": "builtins.str",
	"pathlib.Path.read_bytes": "builtins.bytes",
	"pathlib.Path.open": "io.TextIOWrapper",
	"urllib.parse.urlparse": "urllib.parse.ParseResult",
	"urllib.request.urlopen": "http.client.HTTPResponse",
};
for (const m of [
	"strip",
	"lstrip",
	"rstrip",
	"lower",
	"upper",
	"title",
	"replace",
	"join",
	"format",
	"removeprefix",
	"removesuffix",
	"zfill",
]) {
	PY_RETURNS[`builtins.str.${m}`] = "builtins.str";
}
for (const [f, t] of Object.entries(PY_BUILTIN_CALLS))
	PY_RETURNS[`builtins.${f}`] = `builtins.${t}`;

const PY_PROPS: Record<string, string> = {
	"pathlib.Path.parent": "pathlib.Path",
	"pathlib.Path.name": "builtins.str",
	"pathlib.Path.stem": "builtins.str",
	"pathlib.Path.suffix": "builtins.str",
	"sys.argv": "builtins.list",
	"os.environ": "builtins.dict",
	"subprocess.CompletedProcess.stdout": "builtins.str",
	"subprocess.CompletedProcess.stderr": "builtins.str",
};

export function pythonLang(table: Table): Lang {
	const builtins = new Set(table.builtins?.map((m) => m[0]));
	return {
		table,
		returns: PY_RETURNS,
		aliases(doc) {
			const map = new Map<string, string>();
			for (const m of doc.matchAll(/^[ \t]*import[ \t]+([^#\n]+)/gm)) {
				for (const part of m[1].split(",")) {
					const p = /^\s*([\w.]+)(?:\s+as\s+(\w+))?/.exec(part);
					if (p)
						map.set(
							p[2] ?? p[1].split(".")[0],
							p[2] ? p[1] : p[1].split(".")[0],
						);
				}
			}
			for (const m of doc.matchAll(
				/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(?:\(([^)]*)\)|([^#\n(]+))/gm,
			)) {
				for (const part of (m[2] ?? m[3]).split(",")) {
					const p = /^\s*(\w+)(?:\s+as\s+(\w+))?/.exec(part);
					if (p) map.set(p[2] ?? p[1], `${m[1]}.${p[1]}`);
				}
			}
			return map;
		},
		literal(src) {
			const str = /^(?:[rbfu]{0,2})("""|'''|"|')/i.exec(src);
			if (str) {
				const close = src.indexOf(str[1], str[0].length);
				const bytes = /b/i.test(str[0]);
				return {
					type: bytes ? "builtins.bytes" : "builtins.str",
					length: close < 0 ? src.length : close + str[1].length,
				};
			}
			if (src[0] === "[")
				return { type: "builtins.list", length: skipGroup(src, 0) };
			if (src[0] === "{")
				return { type: "builtins.dict", length: skipGroup(src, 0) };
			return null;
		},
		binding(before, name) {
			const assign = last(
				before,
				new RegExp(
					`(?:^|[\\n;])[ \\t]*${name}[ \\t]*(?::[ \\t]*([\\w.]+)[^=\\n]*)?=(?!=)[ \\t]*([^\\n]+)`,
					"g",
				),
			);
			const withAs = last(
				before,
				new RegExp(`\\bwith[ \\t]+([^\\n]+?)[ \\t]+as[ \\t]+${name}\\b`, "g"),
			);
			const param = last(
				before,
				new RegExp(`[(,]\\s*${name}[ \\t]*:[ \\t]*([\\w.]+)`, "g"),
			);
			const best = [assign, withAs, param]
				.filter((m) => !!m)
				.sort((a, b) => b.index - a.index)[0];
			if (!best) return null;
			if (best === assign)
				return best[1] ? { type: best[1] } : { value: best[2] };
			return best === withAs ? { value: best[1] } : { type: best[1] };
		},
		global: (name) => (builtins.has(name) ? `builtins.${name}` : null),
	};
}

const JS_RETURNS: Record<string, string> = {
	fetch: "Response",
	"Response.text": "String",
	"Response.clone": "Response",
	"document.querySelector": "HTMLElement",
	"document.getElementById": "HTMLElement",
	"document.createElement": "HTMLElement",
	"document.querySelectorAll": "NodeList",
	"HTMLElement.querySelector": "HTMLElement",
	"HTMLElement.closest": "HTMLElement",
	"HTMLElement.querySelectorAll": "NodeList",
	"HTMLElement.getAttribute": "String",
	"Object.keys": "Array",
	"Object.values": "Array",
	"Object.entries": "Array",
	"Array.from": "Array",
	"Array.of": "Array",
	"JSON.stringify": "String",
	"String.split": "Array",
	"Array.join": "String",
	"Promise.then": "Promise",
	"Promise.catch": "Promise",
	"Promise.finally": "Promise",
	"Promise.all": "Promise",
	"Promise.resolve": "Promise",
	"Date.toISOString": "String",
	"Map.get": "",
	"path.join": "String",
	"path.resolve": "String",
	"path.basename": "String",
	"path.dirname": "String",
	"path.extname": "String",
	"fs.readdirSync": "Array",
	"fs.statSync": "fs.Stats",
	"fs.createReadStream": "fs.ReadStream",
	"fs.createWriteStream": "fs.WriteStream",
	"http.createServer": "http.Server",
	"child_process.spawn": "child_process.ChildProcess",
};
for (const m of [
	"trim",
	"trimStart",
	"trimEnd",
	"toLowerCase",
	"toUpperCase",
	"replace",
	"replaceAll",
	"slice",
	"substring",
	"padStart",
	"padEnd",
	"repeat",
	"concat",
]) {
	JS_RETURNS[`String.${m}`] = "String";
}
for (const m of [
	"map",
	"filter",
	"slice",
	"concat",
	"flat",
	"flatMap",
	"sort",
	"reverse",
	"splice",
	"toSorted",
	"toReversed",
]) {
	JS_RETURNS[`Array.${m}`] = "Array";
}

export function jsLang(table: Table): Lang {
	const clean = (m: string) => m.replace(/^node:/, "");
	const TS_TYPES: Record<string, string> = {
		string: "String",
		number: "Number",
		boolean: "Boolean",
	};
	return {
		table,
		returns: JS_RETURNS,
		aliases(doc) {
			const map = new Map<string, string>();
			const names = (list: string, mod: string) => {
				for (const part of list.split(",")) {
					const p =
						/^\s*(?:type\s+)?([\w$]+)(?:\s*(?:\bas\b|:)\s*([\w$]+))?/.exec(
							part,
						);
					if (p) map.set(p[2] ?? p[1], `${mod}.${p[1]}`);
				}
			};
			for (const m of doc.matchAll(
				/\bimport\s+([^'"`;]+?)\s+from\s*['"]([^'"\n]+)['"]/g,
			)) {
				const mod = clean(m[2]);
				const braces = /\{([^}]*)\}/.exec(m[1]);
				if (braces) names(braces[1], mod);
				const star = /\*\s+as\s+([\w$]+)/.exec(m[1]);
				if (star) map.set(star[1], mod);
				const def = /^([\w$]+)\s*(?:,|$)/.exec(m[1]);
				if (def) map.set(def[1], mod);
			}
			for (const m of doc.matchAll(
				/\b(?:const|let|var)\s+(?:([\w$]+)|\{([^}]*)\})\s*=\s*require\(\s*['"]([^'"\n]+)['"]\s*\)/g,
			)) {
				if (m[1]) map.set(m[1], clean(m[3]));
				else names(m[2], clean(m[3]));
			}
			return map;
		},
		literal(src) {
			const q = src[0];
			if (q && QUOTES.includes(q)) {
				const close = src.indexOf(q, 1);
				return { type: "String", length: close < 0 ? src.length : close + 1 };
			}
			if (q === "[") return { type: "Array", length: skipGroup(src, 0) };
			const re = /^\/(?![/*])(?:\\.|[^/\\\n])+\/[a-z]*/.exec(src);
			return re ? { type: "RegExp", length: re[0].length } : null;
		},
		binding(before, raw) {
			const name = escape(raw);
			const assign = last(
				before,
				new RegExp(
					`(?:^|[\\s;{(,])${name}\\s*(?::\\s*([\\w$.]+(?:\\[\\])?)[^=\\n]*)?=(?![=>])\\s*([^\\n]+)`,
					"g",
				),
			);
			const param = last(
				before,
				new RegExp(`[(,]\\s*${name}\\??\\s*:\\s*([\\w$.]+(?:\\[\\])?)`, "g"),
			);
			const best =
				assign && param
					? assign.index >= param.index
						? assign
						: param
					: (assign ?? param);
			if (!best) return null;
			const type = best[1];
			if (type)
				return {
					type: type.endsWith("[]") ? "Array" : (TS_TYPES[type] ?? type),
				};
			return /^require\(/.test(best[2])
				? null
				: { value: best[2].replace(/;\s*$/, "") };
		},
		global: (name) =>
			table[name] ||
			/^(document|JSON|Object|Promise|fetch|Math|console)$/.test(name)
				? name
				: null,
	};
}

/** メンバー一覧。型が分からないときは null */
export function membersOf(
	lang: Lang,
	doc: string,
	pos: number,
	expr: string,
): Member[] | null {
	let type = typeOf(
		lang,
		expr,
		doc.slice(0, pos - expr.length),
		lang.aliases(doc),
	);
	if (type && PY_PROPS[type]) type = PY_PROPS[type];
	return (type && lang.table[type]) || null;
}

/** self / this に続く候補。文書内で使われている属性とメソッドを集める */
export function selfMembers(doc: string, python: boolean): Member[] {
	const out = new Map<string, Member>();
	for (const m of doc.matchAll(python ? /\bself\.(\w+)/g : /\bthis\.([\w$]+)/g))
		out.set(m[1], [m[1], "property"]);
	const defs = python
		? /^[ \t]+(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(\s*(?:self|cls)\b/gm
		: /^[ \t]+(?:(?:async|static|get|set|private|public|protected)[ \t]+)*([\w$]+)[ \t]*\([^)\n]*\)[^;\n{]*\{/gm;
	for (const m of doc.matchAll(defs)) {
		if (
			!/^(if|for|while|switch|catch|function|with|return|constructor)$/.test(
				m[1],
			)
		)
			out.set(m[1], [m[1], "method"]);
	}
	return [...out.values()];
}
