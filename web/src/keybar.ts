import { insertBracket } from "@codemirror/autocomplete";
import {
	copyLineDown,
	cursorCharLeft,
	cursorCharRight,
	cursorGroupLeft,
	cursorGroupRight,
	cursorLineBoundaryBackward,
	cursorLineBoundaryForward,
	cursorLineDown,
	cursorLineUp,
	deleteLine,
	indentLess,
	moveLineDown,
	moveLineUp,
	redo,
	selectCharLeft,
	selectCharRight,
	selectGroupLeft,
	selectGroupRight,
	selectLine,
	selectLineBoundaryBackward,
	selectLineBoundaryForward,
	selectLineDown,
	selectLineUp,
	toggleComment,
	undo,
} from "@codemirror/commands";
import type { Command, EditorView } from "@codemirror/view";
import type { Kind } from "./completions.ts";
import { h } from "./dom.ts";
import { tabCommand } from "./editor.ts";

const SYMBOLS: Record<Kind, string> = {
	python: ": ( ) [ ] { } \" ' _ = . , # + - * / % < > ! @ \\ & |",
	js: "( ) { } [ ] ; = > < ' \" ` . , : ! ? & | $ + - * / _ # @ \\",
	other: "\" ' : - _ / = . , ( ) [ ] { } < > # $ & | * + ; ! ? @ \\ ` ~ %",
};

/** ソフトキーボードの上に出す補助キー */
export function createKeybar(view: EditorView) {
	let selecting = false;

	/** 押してもキーボードが閉じないよう、フォーカスを奪わないボタンにする */
	function key(label: string, title: string, run: () => void, repeat = false) {
		let timer = 0;
		let repeated = false;
		const stop = () => clearTimeout(timer);
		const tick = () => {
			repeated = true;
			run();
			timer = window.setTimeout(tick, 60);
		};
		return h(
			"button",
			{
				type: "button",
				title,
				"aria-label": title,
				tabIndex: -1,
				onmousedown: (e: Event) => e.preventDefault(),
				onpointerdown: () => {
					repeated = false;
					if (repeat) timer = window.setTimeout(tick, 400);
				},
				onpointerup: stop,
				onpointercancel: stop,
				onpointerleave: stop,
				oncontextmenu: (e: Event) => e.preventDefault(),
				onclick: () => {
					if (!repeated) run();
				},
			},
			label,
		);
	}
	const command = (label: string, title: string, c: Command, repeat = false) =>
		key(label, title, () => c(view), repeat);
	const move = (
		label: string,
		title: string,
		plain: Command,
		select: Command,
		repeat = true,
	) => key(label, title, () => (selecting ? select : plain)(view), repeat);

	const selectKey = key("選択", "選択モード（矢印で範囲を広げる）", () => {
		selecting = !selecting;
		selectKey.setAttribute("aria-pressed", String(selecting));
	});
	selectKey.setAttribute("aria-pressed", "false");

	const controls = h(
		"div",
		{ class: "keys" },
		command("⇥", "字下げ・補完の確定", tabCommand),
		command("⇤", "字下げを戻す", indentLess),
		move("←", "左へ", cursorCharLeft, selectCharLeft),
		move("↑", "上へ", cursorLineUp, selectLineUp),
		move("↓", "下へ", cursorLineDown, selectLineDown),
		move("→", "右へ", cursorCharRight, selectCharRight),
		selectKey,
		command("↶", "元に戻す", undo, true),
		command("↷", "やり直す", redo, true),
		move("⇠語", "前の単語へ", cursorGroupLeft, selectGroupLeft),
		move("語⇢", "次の単語へ", cursorGroupRight, selectGroupRight),
		move(
			"行頭",
			"行頭へ",
			cursorLineBoundaryBackward,
			selectLineBoundaryBackward,
			false,
		),
		move(
			"行末",
			"行末へ",
			cursorLineBoundaryForward,
			selectLineBoundaryForward,
			false,
		),
		command("コメント", "コメントの切り替え", toggleComment),
		command("行選択", "行を選択", selectLine),
		command("行複製", "行を複製", copyLineDown),
		command("行↑", "行を上へ移動", moveLineUp, true),
		command("行↓", "行を下へ移動", moveLineDown, true),
		command("行削除", "行を削除", deleteLine),
	);
	const symbols = h("div", { class: "keys symbols" });

	function insert(ch: string) {
		const tr =
			insertBracket(view.state, ch) ??
			view.state.update(view.state.replaceSelection(ch), {
				userEvent: "input.type",
				scrollIntoView: true,
			});
		view.dispatch(tr);
	}

	return {
		el: h(
			"div",
			{ class: "keybar", role: "toolbar", "aria-label": "補助キー" },
			symbols,
			controls,
		),
		setKind(kind: Kind) {
			if (symbols.dataset.kind === kind) return;
			symbols.dataset.kind = kind;
			symbols.replaceChildren(
				...SYMBOLS[kind].split(" ").map((s) => key(s, s, () => insert(s))),
			);
			symbols.scrollLeft = 0;
		},
	};
}
