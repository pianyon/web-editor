import {
	acceptCompletion,
	autocompletion,
	type CompletionSource,
} from "@codemirror/autocomplete";
import { indentLess, indentMore } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import {
	ensureSyntaxTree,
	HighlightStyle,
	indentUnit,
	LanguageDescription,
	syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { type Diagnostic, linter } from "@codemirror/lint";
import { search } from "@codemirror/search";
import {
	Compartment,
	EditorState,
	type Extension,
	Prec,
} from "@codemirror/state";
import { type Command, EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { completionSources, type Kind } from "./completions.ts";

export interface LanguageInfo {
	kind: Kind;
	name: string;
	support: Extension;
	lint: boolean;
}

export async function languageFor(path: string): Promise<LanguageInfo> {
	const name = path.split("/").at(-1)!.toLowerCase();
	const ext = name.slice(name.lastIndexOf(".") + 1);
	if (["py", "pyw", "pyi"].includes(ext))
		return { kind: "python", name: "Python", support: python(), lint: true };
	if (["js", "mjs", "cjs", "jsx"].includes(ext))
		return {
			kind: "js",
			name: "JavaScript",
			support: javascript({ jsx: true }),
			lint: true,
		};
	if (["ts", "mts", "cts", "tsx"].includes(ext)) {
		return {
			kind: "js",
			name: "TypeScript",
			support: javascript({ typescript: true, jsx: ext === "tsx" }),
			lint: true,
		};
	}
	const alias = [
		"service",
		"timer",
		"socket",
		"env",
		"example",
		"conf",
	].includes(ext)
		? "Properties files"
		: ext === "jsonl"
			? "JSON"
			: null;
	const desc = alias
		? LanguageDescription.matchLanguageName(languages, alias)
		: LanguageDescription.matchFilename(languages, name);
	if (!desc)
		return { kind: "other", name: "テキスト", support: [], lint: false };
	try {
		return {
			kind: "other",
			name: desc.name,
			support: await desc.load(),
			lint: ext === "json",
		};
	} catch {
		return {
			kind: "other",
			name: `${desc.name}（未読込）`,
			support: [],
			lint: false,
		}; // 通信エラーでも編集はできるようにする
	}
}

const syntaxLinter = linter(
	(view) => {
		const { state } = view;
		const tree = ensureSyntaxTree(state, state.doc.length, 300);
		const out: Diagnostic[] = [];
		tree?.iterate({
			enter(node) {
				if (!node.type.isError || out.length >= 30) return;
				// 欠けているものを示す幅0のエラーは、直前の文字に印を付ける
				const from =
					node.from === node.to ? Math.max(0, node.from - 1) : node.from;
				const to = Math.max(from, Math.min(node.to, state.doc.lineAt(from).to));
				if (out.at(-1)?.from !== from)
					out.push({ from, to, severity: "error", message: "構文エラー" });
			},
		});
		return out;
	},
	{ delay: 600 },
);

const highlight = HighlightStyle.define([
	{
		tag: [t.keyword, t.modifier, t.operatorKeyword, t.self],
		color: "var(--syn-keyword)",
	},
	{
		tag: [t.string, t.special(t.string), t.regexp, t.inserted],
		color: "var(--syn-string)",
	},
	{ tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
	{ tag: [t.comment, t.meta], color: "var(--syn-comment)" },
	{
		tag: [
			t.function(t.variableName),
			t.function(t.propertyName),
			t.function(t.definition(t.variableName)),
		],
		color: "var(--syn-function)",
	},
	{
		tag: [t.typeName, t.className, t.namespace, t.tagName],
		color: "var(--syn-type)",
	},
	{
		tag: [t.propertyName, t.attributeName, t.labelName],
		color: "var(--syn-property)",
	},
	{ tag: [t.operator, t.punctuation], color: "var(--syn-punctuation)" },
	{ tag: t.heading, color: "var(--syn-function)", fontWeight: "700" },
	{ tag: t.strong, fontWeight: "700" },
	{ tag: t.emphasis, fontStyle: "italic" },
	{
		tag: [t.link, t.url],
		color: "var(--syn-string)",
		textDecoration: "underline",
	},
	{ tag: [t.deleted, t.invalid], color: "var(--danger)" },
]);

const phrases = EditorState.phrases.of({
	Find: "検索",
	Replace: "置換",
	next: "次",
	previous: "前",
	all: "すべて選択",
	"match case": "大文字小文字",
	regexp: "正規表現",
	"by word": "単語単位",
	replace: "置換",
	"replace all": "すべて置換",
	close: "閉じる",
	"Go to line": "行へ移動",
	go: "移動",
	"replaced match on line $": "$行目を置換しました",
	"replaced $ matches": "$件を置換しました",
	"current match": "現在の一致",
	"on line": "行",
});

/** 補完の確定 → 選択範囲の字下げ → 次の字下げ位置まで空白を挿入、の順に試す */
export const tabCommand: Command = (view) => {
	if (acceptCompletion(view)) return true;
	const { state } = view;
	if (state.selection.ranges.some((r) => !r.empty)) return indentMore(view);
	const unit = state.facet(indentUnit);
	view.dispatch(
		state.changeByRange((r) => {
			const col = r.from - state.doc.lineAt(r.from).from;
			const insert =
				unit === "\t" ? "\t" : " ".repeat(unit.length - (col % unit.length));
			return {
				changes: { from: r.from, insert },
				range: r.map(state.changes({ from: r.from, insert }), 1),
			};
		}),
		{ scrollIntoView: true, userEvent: "input" },
	);
	return true;
};

function detectIndent(doc: string, kind: Kind): string {
	const counts = new Map<string, number>();
	for (const m of doc
		.slice(0, 50_000)
		.matchAll(/(?:^|\n)[^\s][^\n]*[:{([>]\s*\n(\t| {2,8})(?=\S)/g)) {
		counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
	}
	return (
		[...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ??
		(kind === "python" ? "    " : "  ")
	);
}

export const languageSlot = new Compartment();
export const wrapSlot = new Compartment();

export function languageExtension(
	info: LanguageInfo,
	doc: string,
	docs: () => string[],
): Extension {
	const sources: CompletionSource[] = completionSources(info.kind, docs);
	return [
		info.support,
		indentUnit.of(detectIndent(doc, info.kind)),
		EditorState.languageData.of(() =>
			sources.map((autocomplete) => ({ autocomplete })),
		),
		info.lint ? syntaxLinter : [],
	];
}

export interface StateOptions {
	doc: string;
	info: LanguageInfo;
	wrap: boolean;
	docs: () => string[];
	keys: { key: string; run: () => void }[];
	onUpdate: (docChanged: boolean) => void;
}

export function createState(o: StateOptions): EditorState {
	return EditorState.create({
		doc: o.doc,
		extensions: [
			// 改行コードが混在するファイルは、\r を文字として残して元のまま保存する
			o.doc.includes("\r") ? EditorState.lineSeparator.of("\n") : [],
			Prec.high(
				keymap.of([
					...o.keys.map((k) => ({
						key: k.key,
						preventDefault: true,
						run: () => {
							k.run();
							return true;
						},
					})),
					{ key: "Tab", run: tabCommand, shift: indentLess },
				]),
			),
			basicSetup,
			autocompletion({ maxRenderedOptions: 60 }),
			search({ top: true }),
			syntaxHighlighting(highlight),
			phrases,
			languageSlot.of(languageExtension(o.info, o.doc, o.docs)),
			wrapSlot.of(o.wrap ? EditorView.lineWrapping : []),
			EditorView.contentAttributes.of({
				autocapitalize: "off",
				autocorrect: "off",
				spellcheck: "false",
				"aria-label": "コード",
			}),
			EditorView.updateListener.of((u) => {
				// 構文チェックの結果は、本文も選択も変えない更新として届く
				if (u.transactions.length) o.onUpdate(u.docChanged);
			}),
		],
	});
}
