import { forEachDiagnostic } from "@codemirror/lint";
import { gotoLine, openSearchPanel } from "@codemirror/search";
import { ApiError, api, type Snippet, setUnauthorizedHandler } from "./api.ts";
import { setSnippets } from "./completions.ts";
import { choose, fail, h, icon, modal, toast } from "./dom.ts";
import { format } from "./format.ts";
import { createKeybar } from "./keybar.ts";
import { forgetOpenTabs, setRoot } from "./root.ts";
import { createSidebar, quickOpen } from "./sidebar.ts";
import "./style.css";
import { Workspace } from "./workspace.ts";

interface Settings {
	theme: "auto" | "light" | "dark";
	fontSize: number;
	wrap: boolean;
}
const settings: Settings = {
	theme: "auto",
	fontSize: 14,
	wrap: false,
	...JSON.parse(localStorage.getItem("settings") ?? "{}"),
};
const root = document.documentElement;
const app = document.getElementById("app")!;

function applySettings() {
	localStorage.setItem("settings", JSON.stringify(settings));
	root.dataset.theme = settings.theme;
	root.style.setProperty("--code-size", `${settings.fontSize}px`);
}
applySettings();

// iOSではキーボードが画面に重なるため、実際に見えている範囲へ画面全体を合わせる
const vv = window.visualViewport;
function fitViewport() {
	if (!vv) return;
	root.style.setProperty("--app-height", `${vv.height}px`);
	root.style.setProperty("--app-top", `${vv.offsetTop}px`);
	root.classList.toggle("keyboard", window.innerHeight - vv.height > 120);
}
vv?.addEventListener("resize", fitViewport);
vv?.addEventListener("scroll", fitViewport);
fitViewport();

const closeDrawer = () => app.classList.remove("drawer");
const openDrawer = (pane?: "files" | "search") => {
	app.classList.add("drawer");
	app.classList.remove("side-hidden");
	if (pane) sidebar.show(pane);
};
function openFile(
	path: string,
	at?: { line: number; col: number; len: number },
) {
	closeDrawer();
	ws.open(path, at).catch(fail);
}

const shortcuts = [
	{ key: "Mod-s", run: () => void ws.save() },
	{ key: "Mod-p", run: () => void quickOpen(openFile) },
	{ key: "Mod-Shift-f", run: () => openDrawer("search") },
	{ key: "Shift-Alt-f", run: () => void runFormat() },
];

const editorHost = h("div", { class: "editor" });
const title = h("button", {
	class: "title",
	title: "ファイルを開く",
	onclick: () => void quickOpen(openFile),
});
const saveButton = h(
	"button",
	{ class: "save", onclick: () => void ws.save() },
	"保存",
);
const tabBar = h("div", {
	class: "tabs",
	role: "tablist",
	"aria-label": "開いているファイル",
});
const status = h("div", { class: "status" });
const empty = h(
	"div",
	{ class: "empty" },
	h("p", {}, "ファイルを開いて編集を始めます。"),
	h(
		"button",
		{ class: "primary", onclick: () => void quickOpen(openFile) },
		"ファイル名で探す",
	),
	h(
		"button",
		{ class: "browse", onclick: () => openDrawer("files") },
		"一覧から選ぶ",
	),
);

const ws = new Workspace({
	parent: editorHost,
	wrap: settings.wrap,
	keys: shortcuts,
	onChange: scheduleRender,
});
const keybar = createKeybar(ws.view);
const sidebar = createSidebar(ws, openFile);

let queued = false;
function scheduleRender() {
	if (queued) return;
	queued = true;
	requestAnimationFrame(() => {
		queued = false;
		render();
	});
}

let tabSignature = "";
function render() {
	const tab = ws.active;
	app.classList.toggle("no-file", !tab);
	title.textContent = tab ? tab.path.split("/").at(-1)! : "Script Editor";
	saveButton.disabled = !tab?.dirty || tab.saving;
	saveButton.textContent = tab?.saving ? "保存中" : "保存";

	const signature = JSON.stringify(
		ws.tabs.map((t) => [t.path, t.dirty, t === tab]),
	);
	if (signature !== tabSignature) {
		tabSignature = signature;
		const names = ws.tabs.map((t) => t.path.split("/").at(-1)!);
		tabBar.replaceChildren(
			...ws.tabs.map((t, i) => {
				// 同名のファイルは親フォルダ名を添えて見分ける
				const dup = names.filter((n) => n === names[i]).length > 1;
				return h(
					"div",
					{ class: t === tab ? "tab current" : "tab" },
					h(
						"button",
						{
							role: "tab",
							"aria-selected": String(t === tab),
							title: t.path,
							onclick: () => {
								ws.activate(t);
								void ws.refresh(t);
							},
						},
						dup ? t.path.split("/").slice(-2).join("/") : names[i],
						t.dirty ? h("span", { class: "dot", "aria-label": "未保存" }) : "",
					),
					h(
						"button",
						{
							class: "icon",
							"aria-label": `${names[i]} を閉じる`,
							onclick: () => void ws.close(t),
						},
						icon("close"),
					),
				);
			}),
		);
		tabBar
			.querySelector(".current")
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
		sidebar.mark();
	}
	if (tab) {
		const { state } = ws.view;
		const head = state.selection.main.head;
		const line = state.doc.lineAt(head);
		const selected = state.selection.ranges.reduce(
			(n, r) => n + r.to - r.from,
			0,
		);
		let errors = 0;
		forEachDiagnostic(state, () => {
			errors++;
		});
		const indent = ws.indent === "\t" ? "タブ" : `空白${ws.indent.length}`;
		status.replaceChildren(
			h(
				"span",
				{},
				`${line.number}行 ${head - line.from + 1}列${selected ? `（${selected}文字選択）` : ""}`,
			),
			...(errors
				? [h("span", { class: "errors" }, `構文エラー ${errors}`)]
				: []),
			h("span", { class: "path" }, tab.path),
			h(
				"span",
				{},
				`${tab.info.name} ・ ${indent}${tab.eol === "\r\n" ? " ・ CRLF" : ""}`,
			),
		);
		keybar.setKind(tab.info.kind);
	}
}

async function runFormat() {
	const tab = ws.active;
	if (!tab) return;
	const source = ws.view.state.doc;
	try {
		const result = await format(tab.path, source.toString(), ws.indent);
		if (result === null)
			return toast("この種類のファイルの整形には対応していません");
		if (ws.active !== tab || !ws.view.state.doc.eq(source))
			return toast("整形中に編集されたため、取りやめました");
		ws.replaceDoc(tab, result);
		toast("整形しました");
	} catch (e) {
		toast(
			`整形できません: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`,
			true,
		);
	}
}

let snippets: Snippet[] = [];
async function loadSnippets() {
	snippets = await api.snippets();
	setSnippets(snippets);
}

async function manageSnippets() {
	for (;;) {
		const picked = await choose<number>(
			"スニペット",
			[
				...snippets.map((s, i) => ({
					label: s.prefix,
					value: i,
					hint: s.body.split("\n")[0].slice(0, 60),
				})),
				{ label: "＋ 新しく作る", value: -1 },
			],
			"入力中の補完候補に出ます。",
		);
		if (picked === null) return;
		const current = snippets[picked] ?? {
			lang: "python",
			prefix: "",
			body: "",
		};
		const result = await modal<Snippet | "delete">(
			picked < 0 ? "新しいスニペット" : "スニペットの編集",
			(close) => {
				const lang = h(
					"select",
					{},
					...[
						["python", "Python"],
						["js", "JavaScript / TypeScript"],
						["other", "その他の言語"],
						["all", "すべて"],
					].map(([value, label]) =>
						h("option", { value, selected: value === current.lang }, label),
					),
				);
				const prefix = h("input", {
					value: current.prefix,
					pattern: "\\S{1,50}",
					required: true,
					autocapitalize: "off",
					spellcheck: false,
				});
				const body = h("textarea", {
					value: current.body,
					rows: 8,
					required: true,
					autocapitalize: "off",
					spellcheck: false,
				});
				for (const i of [prefix, body]) i.setAttribute("autocorrect", "off");
				return [
					h(
						"form",
						{
							onsubmit: (e: Event) => {
								e.preventDefault();
								close({
									lang: lang.value,
									prefix: prefix.value,
									body: body.value,
								});
							},
						},
						h("label", {}, "言語", lang),
						h("label", {}, "呼び出す名前（空白なし）", prefix),
						h("label", {}, "内容（${名前} の位置へTabで移動できます）", body),
						h(
							"div",
							{ class: "row" },
							...(picked < 0
								? []
								: [
										h(
											"button",
											{
												type: "button",
												class: "danger",
												onclick: () => close("delete"),
											},
											"削除",
										),
									]),
							h(
								"button",
								{ type: "button", class: "quiet", onclick: () => close(null) },
								"キャンセル",
							),
							h("button", { class: "primary" }, "保存"),
						),
					),
				];
			},
		);
		if (!result) continue;
		const next = snippets.filter((_, i) => i !== picked);
		if (result !== "delete") next.push(result);
		try {
			await api.saveSnippets(next);
			await loadSnippets();
		} catch (e) {
			fail(e);
		}
	}
}

async function menu() {
	const themes = { auto: "端末に合わせる", light: "ライト", dark: "ダーク" };
	const act = await choose("メニュー", [
		...(ws.active
			? [
					{
						label: "整形",
						value: "format",
						hint: "Python、JS/TS、JSON、HTML、CSS、Markdown、YAML",
					},
					{ label: "ファイル内を検索・置換", value: "find" },
					{ label: "行へ移動", value: "goto" },
				]
			: []),
		{ label: "すべてのファイルから検索", value: "search" },
		{ label: "スニペット", value: "snippets" },
		{
			label: settings.wrap ? "行の折り返しをやめる" : "行を折り返す",
			value: "wrap",
		},
		{ label: "文字の大きさ", value: "font", hint: `${settings.fontSize}px` },
		{ label: "配色", value: "theme", hint: themes[settings.theme] },
		{ label: "ログアウト", value: "logout", danger: true },
	]);
	switch (act) {
		case "format":
			return runFormat();
		case "find":
			return void openSearchPanel(ws.view);
		case "goto":
			return void gotoLine(ws.view);
		case "search":
			return openDrawer("search");
		case "snippets":
			return manageSnippets();
		case "wrap":
			settings.wrap = !settings.wrap;
			ws.setWrap(settings.wrap);
			break;
		case "font":
			settings.fontSize =
				(await choose(
					"文字の大きさ",
					[12, 13, 14, 15, 16, 18, 20].map((n) => ({
						label: `${n}px`,
						value: n,
					})),
				)) ?? settings.fontSize;
			ws.view.requestMeasure();
			break;
		case "theme":
			settings.theme =
				(await choose(
					"配色",
					(["auto", "light", "dark"] as const).map((t) => ({
						label: themes[t],
						value: t,
					})),
				)) ?? settings.theme;
			break;
		case "logout":
			return logout();
	}
	applySettings();
}

async function logout() {
	const dirty = ws.tabs.filter((t) => t.dirty).length;
	if (
		dirty &&
		!(await choose(`未保存のファイルが${dirty}件あります`, [
			{ label: "変更を捨ててログアウト", value: true, danger: true },
		]))
	)
		return;
	try {
		await api.logout();
		await ws.clearDrafts();
		forgetOpenTabs();
		leaving = true;
		location.reload();
	} catch (e) {
		fail(e);
	}
}

let loginShown: Promise<void> | null = null;
function login(): Promise<void> {
	return (loginShown ??= new Promise<void>((resolve) => {
		const password = h("input", {
			type: "password",
			name: "password",
			autocomplete: "current-password",
			required: true,
		});
		const error = h("p", { class: "error-text", role: "alert" });
		const button = h("button", { class: "primary" }, "ログイン");
		const dialog = h(
			"dialog",
			{
				class: "login",
				"aria-label": "ログイン",
				oncancel: (e: Event) => e.preventDefault(),
			},
			h("h1", {}, "Script Editor"),
			h(
				"form",
				{
					onsubmit: async (e: Event) => {
						e.preventDefault();
						button.disabled = true;
						error.textContent = "";
						try {
							await api.login(password.value);
							dialog.close();
							dialog.remove();
							loginShown = null;
							resolve();
						} catch (err) {
							error.textContent = (err as Error).message;
							password.select();
						} finally {
							button.disabled = false;
						}
					},
				},
				// パスワード管理アプリが対象を見分けられるよう、固定のユーザー名を添える
				h("input", {
					name: "username",
					autocomplete: "username",
					value: "script-editor",
					readOnly: true,
					hidden: true,
				}),
				h("label", {}, "パスワード", password),
				error,
				button,
			),
		);
		document.body.append(dialog);
		dialog.showModal();
	}));
}
setUnauthorizedHandler(() => {
	if (started) void login();
});

let started = false;
let leaving = false;

app.append(
	h(
		"header",
		{},
		h(
			"button",
			{
				class: "icon",
				"aria-label": "ファイル一覧",
				onclick: () => {
					if (matchMedia("(min-width: 800px)").matches)
						app.classList.toggle("side-hidden");
					else app.classList.toggle("drawer");
				},
			},
			icon("menu"),
		),
		title,
		h(
			"button",
			{
				class: "icon",
				"aria-label": "ファイル内を検索",
				onclick: () => {
					if (ws.active) openSearchPanel(ws.view);
				},
			},
			icon("search"),
		),
		saveButton,
		h(
			"button",
			{ class: "icon", "aria-label": "メニュー", onclick: () => void menu() },
			icon("more"),
		),
	),
	h(
		"div",
		{ class: "body" },
		sidebar.el,
		h("div", { class: "scrim", onclick: closeDrawer }),
		h("main", {}, tabBar, editorHost, empty, status, keybar.el),
	),
);
render();

window.addEventListener("keydown", (e) => {
	// エディタの外にフォーカスがあるときのショートカット
	if (
		e.defaultPrevented ||
		document.querySelector("dialog[open]") ||
		!(e.metaKey || e.ctrlKey)
	)
		return;
	const key = e.key.toLowerCase();
	const run =
		key === "s"
			? shortcuts[0].run
			: key === "p"
				? shortcuts[1].run
				: key === "f" && e.shiftKey
					? shortcuts[2].run
					: null;
	if (run) {
		e.preventDefault();
		run();
	}
});
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "hidden") ws.flushDrafts();
	else if (started) void ws.refresh();
});
window.addEventListener("pagehide", () => ws.flushDrafts());
window.addEventListener("beforeunload", (e) => {
	if (!leaving && ws.tabs.some((t) => t.dirty)) e.preventDefault();
});

async function start() {
	try {
		const session = await api.session().catch(async (e) => {
			if (!(e instanceof ApiError) || e.code !== "login_required") throw e;
			await login();
			return api.session();
		});
		setRoot(session.root);
	} catch (e) {
		fail(e); // オフラインでも、端末に残した下書きは開けるようにする
	}
	started = true;
	await Promise.all([
		sidebar.refresh(),
		loadSnippets().catch(fail),
		ws.restore(),
	]);
	app.classList.add("ready");
}
void start();
