import { api, type Entry, type FileMatches } from "./api.ts";
import { ask, choose, fail, h, icon, modal, toast } from "./dom.ts";
import { currentRoot } from "./root.ts";
import type { Workspace } from "./workspace.ts";

const EXPANDED_KEY = "expanded";

export function createSidebar(
	ws: Workspace,
	openFile: (
		path: string,
		at?: { line: number; col: number; len: number },
	) => void,
) {
	const expanded = new Set<string>(
		JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]"),
	);
	const remember = () =>
		localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded]));

	// ---- ファイル一覧 ----
	const tree = h("div", { class: "tree" });

	async function renderDir(
		path: string,
		depth: number,
	): Promise<HTMLElement[]> {
		const entries = await api.tree(path);
		const rows = await Promise.all(
			entries.map(async (entry) => {
				const children = h("div", {});
				if (entry.type === "dir" && expanded.has(entry.path)) {
					children.append(
						...(await renderDir(entry.path, depth + 1).catch(() => {
							expanded.delete(entry.path);
							return [];
						})),
					);
				}
				return [row(entry, depth, children), children];
			}),
		);
		return rows.flat();
	}

	function row(entry: Entry, depth: number, children: HTMLElement) {
		const isDir = entry.type === "dir";
		const main = h(
			"button",
			{
				class: "entry",
				disabled: entry.locked,
				title: entry.locked
					? `${entry.name}（機密の可能性があるため開けません）`
					: entry.path,
				onclick: async () => {
					if (!isDir) return openFile(entry.path);
					if (expanded.delete(entry.path)) children.replaceChildren();
					else {
						try {
							children.replaceChildren(
								...(await renderDir(entry.path, depth + 1)),
							);
							expanded.add(entry.path);
						} catch (e) {
							fail(e);
						}
					}
					main.setAttribute("aria-expanded", String(expanded.has(entry.path)));
					remember();
				},
			},
			icon(entry.locked ? "lock" : isDir ? "folder" : "file"),
			h("span", {}, entry.name),
		);
		main.style.paddingLeft = `${12 + depth * 14}px`;
		if (isDir)
			main.setAttribute("aria-expanded", String(expanded.has(entry.path)));
		else main.dataset.path = entry.path;
		return h(
			"div",
			{ class: "tree-row" },
			main,
			...(entry.locked
				? []
				: [
						h(
							"button",
							{
								class: "icon",
								"aria-label": `${entry.name} の操作`,
								onclick: () => void actions(entry),
							},
							icon("more"),
						),
					]),
		);
	}

	async function refresh() {
		rootLabel.textContent = rootLabel.title = currentRoot();
		try {
			const top = tree.scrollTop;
			tree.replaceChildren(...(await renderDir("", 0)));
			tree.scrollTop = top;
			mark();
		} catch (e) {
			fail(e);
		}
	}

	function mark() {
		for (const el of tree.querySelectorAll<HTMLElement>("[data-path]")) {
			el.classList.toggle("current", el.dataset.path === ws.active?.path);
		}
	}

	async function create(dir: string, type: "file" | "dir") {
		const label = type === "file" ? "ファイル" : "フォルダ";
		const path = await ask(
			`新しい${label}`,
			`${currentRoot()} からの${label}のパス`,
			dir ? `${dir}/` : "",
			"作成",
		);
		if (!path) return;
		try {
			await api.create(path, type);
			for (
				let p = path.lastIndexOf("/");
				p > 0;
				p = path.lastIndexOf("/", p - 1)
			)
				expanded.add(path.slice(0, p));
			if (type === "dir") expanded.add(path);
			remember();
			await refresh();
			if (type === "file") openFile(path);
		} catch (e) {
			fail(e);
		}
	}

	async function actions(entry: Entry) {
		const isDir = entry.type === "dir";
		const act = await choose(entry.path, [
			...(isDir
				? [
						{ label: "ここにファイルを作る", value: "file" },
						{ label: "ここにフォルダを作る", value: "dir" },
					]
				: []),
			{ label: "名前の変更・移動", value: "rename" },
			{
				label: "削除",
				value: "trash",
				danger: true,
				hint: "サーバーのゴミ箱へ移します",
			},
		]);
		try {
			if (act === "file" || act === "dir") await create(entry.path, act);
			if (act === "rename") {
				const to = await ask(
					"名前の変更・移動",
					"新しいパス",
					entry.path,
					"変更",
					!isDir,
				);
				if (!to || to === entry.path) return;
				await api.rename(entry.path, to);
				await ws.renamed(entry.path, to);
				await refresh();
			}
			if (act === "trash") {
				const unsaved = ws.affected(entry.path).some((t) => t.dirty)
					? "未保存の変更も失われます。"
					: "";
				const ok = await choose(
					`${entry.name} を削除しますか？`,
					[{ label: "削除する", value: true, danger: true }],
					`${isDir ? "中身もすべて削除します。" : ""}${unsaved}`,
				);
				if (!ok) return;
				await api.trash(entry.path);
				ws.removed(entry.path);
				await refresh();
				toast("ゴミ箱へ移しました");
			}
		} catch (e) {
			fail(e);
		}
	}

	const rootLabel = h("strong", {}, currentRoot());
	const filesPane = h(
		"section",
		{ class: "pane" },
		h(
			"div",
			{ class: "pane-tools" },
			rootLabel,
			h(
				"button",
				{
					class: "icon",
					"aria-label": "新しいファイル",
					onclick: () => void create("", "file"),
				},
				icon("plus"),
			),
			h(
				"button",
				{
					class: "icon",
					"aria-label": "一覧を更新",
					onclick: () => void refresh(),
				},
				icon("refresh"),
			),
		),
		tree,
	);

	// ---- 横断検索 ----
	const query = h("input", {
		type: "search",
		placeholder: "すべてのファイルから検索",
		"aria-label": "検索語",
		autocapitalize: "off",
		spellcheck: false,
		enterKeyHint: "search",
	});
	const replacement = h("input", {
		placeholder: "置換後の文字列",
		"aria-label": "置換後の文字列",
		autocapitalize: "off",
		spellcheck: false,
	});
	for (const i of [query, replacement]) i.setAttribute("autocorrect", "off");
	const caseBox = h("input", { type: "checkbox" });
	const summary = h("p", { class: "summary", role: "status" });
	const results = h("div", { class: "results" });
	const replaceButton = h(
		"button",
		{ type: "button", disabled: true, onclick: () => void replaceAll() },
		"すべて置換",
	);
	let found: { q: string; cs: boolean; files: FileMatches[] } | null = null;
	let searchId = 0;

	async function runSearch() {
		const q = query.value;
		if (!q) return;
		const id = ++searchId;
		found = null;
		replaceButton.disabled = true;
		summary.textContent = "検索中…";
		try {
			const cs = caseBox.checked;
			const r = await api.search(q, cs);
			if (id !== searchId) return;
			found = { q, cs, files: r.files };
			const count = r.files.reduce((n, f) => n + f.matches.length, 0);
			summary.textContent = count
				? `${r.files.length}ファイル、${count}件${r.truncated ? "（上限に達したため、残りは表示していません）" : ""}`
				: "見つかりませんでした";
			// 上限で打ち切られた結果では、見えていない箇所まで置換してしまう
			replaceButton.disabled = !count || r.truncated;
			results.replaceChildren(
				...r.files.map((f) =>
					h(
						"details",
						{ open: r.files.length <= 20 },
						h(
							"summary",
							{},
							f.path,
							h("span", { class: "count" }, String(f.matches.length)),
						),
						...f.matches.map((m) =>
							h(
								"button",
								{ class: "match", onclick: () => openFile(f.path, m) },
								h("span", { class: "line" }, String(m.line)),
								h("code", {}, m.text),
							),
						),
					),
				),
			);
		} catch (e) {
			if (id !== searchId) return;
			summary.textContent = "";
			fail(e);
		}
	}

	async function replaceAll() {
		if (!found) return;
		const { q, cs, files } = found;
		const dirty = ws.tabs.filter(
			(t) => t.dirty && files.some((f) => f.path === t.path),
		);
		if (dirty.length)
			return toast(
				`先に保存してください: ${dirty.map((t) => t.path).join(", ")}`,
				true,
			);
		const count = files.reduce((n, f) => n + f.matches.length, 0);
		const ok = await choose(
			`${files.length}ファイルの${count}件を置換しますか？`,
			[{ label: "置換する", value: true, danger: true }],
			`「${q}」→「${replacement.value}」。閉じているファイルは元に戻せません。`,
		);
		if (!ok) return;
		try {
			const r = await api.replace(
				q,
				replacement.value,
				cs,
				files.map(({ path, hash }) => ({ path, hash })),
			);
			for (const t of ws.tabs)
				if (r.changed.includes(t.path)) await ws.refresh(t);
			await runSearch();
			if (r.failed.length)
				toast(
					`${r.failed.length}件は置換できませんでした: ${r.failed.map((f) => `${f.path}（${f.message}）`).join("、")}`,
					true,
				);
			else toast(`${r.changed.length}ファイルを置換しました`);
		} catch (e) {
			fail(e);
		}
	}

	const searchPane = h(
		"section",
		{ class: "pane", hidden: true },
		h(
			"form",
			{
				class: "search-form",
				onsubmit: (e: Event) => {
					e.preventDefault();
					query.blur();
					void runSearch();
				},
			},
			query,
			h(
				"div",
				{ class: "row" },
				h("label", { class: "check" }, caseBox, "大文字小文字を区別"),
				h("button", { class: "primary" }, "検索"),
			),
			h("div", { class: "row" }, replacement, replaceButton),
		),
		summary,
		results,
	);

	const tabs = (["files", "search"] as const).map((id) =>
		h(
			"button",
			{ role: "tab", onclick: () => show(id) },
			id === "files" ? "ファイル" : "検索",
		),
	);
	function show(id: "files" | "search") {
		filesPane.hidden = id !== "files";
		searchPane.hidden = id !== "search";
		tabs.forEach((t, i) =>
			t.setAttribute("aria-selected", String((i === 0) === (id === "files"))),
		);
		if (id === "search") query.focus();
	}
	show("files");

	return {
		el: h(
			"aside",
			{ class: "sidebar" },
			h("div", { class: "side-tabs", role: "tablist" }, ...tabs),
			filesPane,
			searchPane,
		),
		refresh,
		mark,
		show,
	};
}

/** 名前の一部を順に打つだけで絞り込めるファイル選択 */
export async function quickOpen(openFile: (path: string) => void) {
	let files: string[];
	try {
		files = await api.files();
	} catch (e) {
		return fail(e);
	}
	const score = (path: string, q: string) => {
		const p = path.toLowerCase();
		const direct = p.lastIndexOf(q);
		if (direct >= 0)
			return 1000 - path.length - (direct > p.lastIndexOf("/") ? 0 : 300);
		let i = -1;
		for (const c of q) if ((i = p.indexOf(c, i + 1)) < 0) return null;
		return -path.length;
	};
	const picked = await modal<string>(
		"ファイルを開く",
		(close) => {
			let hits: string[] = [];
			const list = h("div", { class: "choices quick" });
			const update = () => {
				const q = input.value.toLowerCase().replace(/\s/g, "");
				hits = files
					.map((f) => [f, score(f, q)] as const)
					.filter(([, s]) => s !== null)
					.sort((a, b) => b[1]! - a[1]!)
					.slice(0, 50)
					.map(([f]) => f);
				list.replaceChildren(
					...hits.map((f) =>
						h(
							"button",
							{ onclick: () => close(f) },
							f.split("/").at(-1)!,
							h(
								"small",
								{},
								f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : currentRoot(),
							),
						),
					),
				);
			};
			const input = h("input", {
				type: "search",
				placeholder: "ファイル名",
				"aria-label": "ファイル名",
				autocapitalize: "off",
				spellcheck: false,
				oninput: update,
			});
			input.setAttribute("autocorrect", "off");
			update();
			setTimeout(() => input.focus());
			return [
				h(
					"form",
					{
						onsubmit: (e: Event) => {
							e.preventDefault();
							if (hits[0]) close(hits[0]);
						},
					},
					input,
				),
				list,
			];
		},
		"tall",
	);
	if (picked) openFile(picked);
}
