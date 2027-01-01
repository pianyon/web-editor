import { indentUnit } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createStore, del, get, keys, set } from "idb-keyval";
import { ApiError, api } from "./api.ts";
import { choose, fail, toast } from "./dom.ts";
import {
	createState,
	type LanguageInfo,
	languageExtension,
	languageFor,
	languageSlot,
	wrapSlot,
} from "./editor.ts";
import { draftKey, draftPaths, openTabsKey } from "./root.ts";

export interface Tab {
	path: string;
	state: EditorState;
	info: LanguageInfo;
	/** 最後に読み書きした時点のサーバー側の内容。保存時の衝突検出に使う */
	hash: string;
	saved: Text;
	eol: "\n" | "\r\n";
	dirty: boolean;
	scroll: number;
	saving: boolean;
}

interface Draft {
	doc: string;
	eol: "\n" | "\r\n";
	hash: string;
}

const drafts = createStore("web-editor", "drafts");

/** CRLFだけのファイルは内部でLFに揃え、保存時に戻す。混在している場合は手を加えない */
function splitEol(content: string): { doc: string; eol: "\n" | "\r\n" } {
	const crlf =
		content.includes("\r\n") && !/(^|[^\r])\n|\r(?!\n)/.test(content);
	return crlf
		? { doc: content.replaceAll("\r\n", "\n"), eol: "\r\n" }
		: { doc: content, eol: "\n" };
}

const textOf = (doc: Text, eol = "\n") => doc.sliceString(0, doc.length, eol);

export class Workspace {
	tabs: Tab[] = [];
	active: Tab | null = null;
	view: EditorView;
	wrap: boolean;
	private onChange: () => void;
	private keys: { key: string; run: () => void }[];
	private opening = new Map<string, Promise<Tab>>();
	private draftTimers = new Map<Tab, number>();
	private draftWarned = false;

	constructor(o: {
		parent: HTMLElement;
		wrap: boolean;
		keys: { key: string; run: () => void }[];
		onChange: () => void;
	}) {
		this.view = new EditorView({ parent: o.parent });
		this.wrap = o.wrap;
		this.keys = o.keys;
		this.onChange = o.onChange;
	}

	private docs = () => this.tabs.map((t) => textOf(this.stateOf(t).doc));
	stateOf(tab: Tab) {
		return tab === this.active ? this.view.state : tab.state;
	}

	private makeState(tab: Pick<Tab, "info">, doc: string) {
		return createState({
			doc,
			info: tab.info,
			wrap: this.wrap,
			docs: this.docs,
			keys: this.keys,
			onUpdate: (changed) => {
				const t = this.active;
				if (t && changed) this.changed(t);
				this.onChange();
			},
		});
	}

	private changed(tab: Tab) {
		tab.dirty = !this.stateOf(tab).doc.eq(tab.saved);
		clearTimeout(this.draftTimers.get(tab));
		this.draftTimers.set(
			tab,
			window.setTimeout(() => void this.storeDraft(tab), 300),
		);
	}

	private async storeDraft(tab: Tab) {
		clearTimeout(this.draftTimers.get(tab));
		this.draftTimers.delete(tab);
		if (!this.tabs.includes(tab)) return;
		try {
			if (tab.dirty) {
				const draft: Draft = {
					doc: textOf(this.stateOf(tab).doc),
					eol: tab.eol,
					hash: tab.hash,
				};
				await set(draftKey(tab.path), draft, drafts);
			} else await del(draftKey(tab.path), drafts);
		} catch {
			if (!this.draftWarned)
				toast("端末に下書きを保存できません。こまめに保存してください", true);
			this.draftWarned = true;
		}
	}

	flushDrafts() {
		for (const tab of this.draftTimers.keys()) void this.storeDraft(tab);
	}

	async clearDrafts() {
		for (const k of await keys(drafts)) await del(k, drafts);
	}

	private load(path: string): Promise<Tab> {
		const pending = this.opening.get(path);
		if (pending) return pending;
		const run = (async () => {
			const draft = await get<Draft>(draftKey(path), drafts).catch(() => undefined);
			let content: string | null = null;
			let hash = "";
			try {
				({ content, hash } = await api.read(path));
			} catch (e) {
				// 接続できない、または元ファイルが消えた場合でも、下書きだけは開けるようにする
				if (
					!draft ||
					!(e instanceof ApiError) ||
					!["offline", "not_found"].includes(e.code)
				)
					throw e;
				toast(
					e.code === "offline"
						? "オフラインのため、端末の下書きを開きました"
						: "元のファイルがありません。下書きを開きました",
					true,
				);
			}
			const info = await languageFor(path);
			const server = splitEol(content ?? "");
			const saved = this.makeState({ info }, server.doc);
			const restored = draft && (content === null || draft.doc !== server.doc);
			const tab: Tab = {
				path,
				info,
				state: restored ? this.makeState({ info }, draft.doc) : saved,
				saved: saved.doc,
				// 下書きを作った後にサーバー側が変わっていれば、保存時に衝突として気づける
				hash: restored ? draft.hash : hash,
				eol: restored ? draft.eol : server.eol,
				dirty: !!restored,
				scroll: 0,
				saving: false,
			};
			if (restored && content !== null) toast("保存前の編集内容を復元しました");
			if (draft && !restored) void del(draftKey(path), drafts).catch(() => {});
			this.tabs.push(tab);
			return tab;
		})();
		this.opening.set(path, run);
		return run.finally(() => this.opening.delete(path));
	}

	async open(path: string, at?: { line: number; col: number; len: number }) {
		const existing = this.tabs.find((t) => t.path === path);
		const tab = existing ?? (await this.load(path));
		this.activate(tab);
		if (existing) void this.refresh(tab);
		if (at) {
			const line = this.view.state.doc.line(
				Math.min(at.line, this.view.state.doc.lines),
			);
			const from = Math.min(line.from + at.col, line.to);
			this.view.dispatch({
				selection: { anchor: from, head: Math.min(from + at.len, line.to) },
				effects: EditorView.scrollIntoView(from, { y: "center" }),
			});
		}
	}

	private stash() {
		if (!this.active) return;
		this.active.state = this.view.state;
		this.active.scroll = this.view.scrollDOM.scrollTop;
	}

	activate(tab: Tab) {
		if (tab !== this.active) {
			this.stash();
			this.active = tab;
			this.view.setState(tab.state);
			this.applyWrap();
			requestAnimationFrame(() => {
				if (this.active === tab && tab.scroll)
					this.view.scrollDOM.scrollTop = tab.scroll;
			});
		}
		this.remember();
		this.onChange();
	}

	async close(tab: Tab) {
		if (tab.dirty) {
			const answer = await choose(
				`${tab.path.split("/").at(-1)} は未保存です`,
				[
					{ label: "保存して閉じる", value: "save" },
					{ label: "変更を捨てて閉じる", value: "discard", danger: true },
				],
			);
			if (!answer || (answer === "save" && !(await this.save(tab)))) return;
		}
		this.drop(tab);
	}

	private drop(tab: Tab) {
		const i = this.tabs.indexOf(tab);
		if (i < 0) return;
		clearTimeout(this.draftTimers.get(tab));
		this.draftTimers.delete(tab);
		this.tabs.splice(i, 1);
		void del(draftKey(tab.path), drafts).catch(() => {});
		if (this.active === tab) {
			this.active = null;
			const next = this.tabs[i] ?? this.tabs[i - 1];
			if (next) this.activate(next);
		}
		this.remember();
		this.onChange();
	}

	async save(tab = this.active): Promise<boolean> {
		if (!tab || tab.saving) return false;
		tab.saving = true;
		this.onChange();
		try {
			const doc = this.stateOf(tab).doc;
			const content = textOf(doc, tab.eol);
			const written = await this.push(tab, content);
			if (!written) return false;
			tab.hash = written;
			tab.saved = doc;
			tab.dirty = !this.stateOf(tab).doc.eq(doc); // 送信中に打った分は未保存のまま残す
			await this.storeDraft(tab);
			toast("保存しました");
			return !tab.dirty;
		} catch (e) {
			if (e instanceof ApiError && e.code === "offline")
				toast("接続できません。編集内容は端末に残しています", true);
			else fail(e);
			return false;
		} finally {
			tab.saving = false;
			this.onChange();
		}
	}

	/** 保存後のハッシュを返す。利用者が取りやめたときは null */
	private async push(tab: Tab, content: string): Promise<string | null> {
		let base = tab.hash;
		for (;;) {
			try {
				return (await api.write(tab.path, content, base)).hash;
			} catch (e) {
				if (!(e instanceof ApiError)) throw e;
				if (e.code === "not_found") {
					const ok = await choose(
						"元のファイルがありません",
						[{ label: "この内容で作り直す", value: true }],
						tab.path,
					);
					if (!ok) return null;
					await api.create(tab.path, "file", content);
					return (await api.read(tab.path)).hash;
				}
				if (e.code !== "conflict" || !e.hash) throw e;
				const answer = await choose(
					"別の場所で変更されています",
					[
						{
							label: "サーバーの内容を読み込む",
							value: "theirs",
							hint: "「元に戻す」で自分の内容に戻せます",
						},
						{ label: "自分の内容で上書きする", value: "mine", danger: true },
					],
					"このファイルを開いた後に、ほかの端末かプログラムが書き換えました。",
				);
				if (answer === "theirs") this.adopt(tab, await api.read(tab.path));
				if (answer !== "mine") return null;
				base = e.hash;
			}
		}
	}

	/** サーバーの内容に差し替える。通常の編集と同じく、元に戻せる */
	private adopt(tab: Tab, file: { content: string; hash: string }) {
		const { doc, eol } = splitEol(file.content);
		this.replaceDoc(tab, doc);
		tab.hash = file.hash;
		tab.eol = eol;
		tab.saved = this.stateOf(tab).doc;
		tab.dirty = false;
		void this.storeDraft(tab);
		this.onChange();
	}

	/** 変わった範囲だけを置き換え、カーソル位置をなるべく保つ */
	replaceDoc(tab: Tab, next: string) {
		const state = this.stateOf(tab);
		const prev = textOf(state.doc);
		if (prev === next) return;
		let start = 0;
		const max = Math.min(prev.length, next.length);
		while (start < max && prev[start] === next[start]) start++;
		let end = 0;
		while (
			end < max - start &&
			prev[prev.length - 1 - end] === next[next.length - 1 - end]
		)
			end++;
		const spec = {
			changes: {
				from: start,
				to: prev.length - end,
				insert: state.toText(next.slice(start, next.length - end)),
			},
			userEvent: "input.replace",
		};
		if (tab === this.active) this.view.dispatch(spec);
		else {
			tab.state = state.update(spec).state;
			this.changed(tab);
		}
	}

	/** ほかの場所での変更を取り込む。未保存の編集があるときは知らせるだけにする */
	async refresh(tab = this.active) {
		if (!tab || tab.saving) return;
		try {
			const file = await api.read(tab.path);
			if (file.hash === tab.hash || tab.saving) return;
			if (tab.dirty) toast("このファイルは別の場所でも変更されています", true);
			else {
				this.adopt(tab, file);
				toast("別の場所での変更を読み込みました");
			}
		} catch {
			/* 一時的な切断などは、次に保存するときに知らせる */
		}
	}

	async renamed(from: string, to: string) {
		for (const tab of this.tabs) {
			if (tab.path !== from && !tab.path.startsWith(from + "/")) continue;
			void del(draftKey(tab.path), drafts).catch(() => {});
			tab.path = to + tab.path.slice(from.length);
			tab.info = await languageFor(tab.path);
			const state = this.stateOf(tab);
			const effects = languageSlot.reconfigure(
				languageExtension(tab.info, textOf(state.doc), this.docs),
			);
			if (tab === this.active) this.view.dispatch({ effects });
			else tab.state = state.update({ effects }).state;
			await this.storeDraft(tab);
		}
		this.remember();
		this.onChange();
	}

	affected(path: string) {
		return this.tabs.filter(
			(t) => t.path === path || t.path.startsWith(path + "/"),
		);
	}
	removed(path: string) {
		for (const tab of this.affected(path)) this.drop(tab);
	}

	setWrap(wrap: boolean) {
		this.wrap = wrap;
		this.applyWrap();
	}
	private applyWrap() {
		this.view.dispatch({
			effects: wrapSlot.reconfigure(this.wrap ? EditorView.lineWrapping : []),
		});
	}

	get indent() {
		return this.view.state.facet(indentUnit);
	}

	private remember() {
		localStorage.setItem(
			openTabsKey(),
			JSON.stringify({
				tabs: this.tabs.map((t) => t.path),
				active: this.active?.path,
			}),
		);
	}

	/** 前回のタブに加え、タブの記録から漏れた下書きも開き直す */
	async restore() {
		let last: { tabs?: string[]; active?: string } = {};
		try {
			last = JSON.parse(localStorage.getItem(openTabsKey()) ?? "{}");
		} catch {
			/* 壊れていれば、何も開いていない状態から始める */
		}
		const withDraft = draftPaths(
			await keys<string>(drafts).catch((): string[] => []),
		);
		for (const path of new Set([...(last.tabs ?? []), ...withDraft])) {
			try {
				await this.load(path);
			} catch (e) {
				if (!(e instanceof ApiError && e.code === "not_found")) fail(e);
			}
		}
		const tab = this.tabs.find((t) => t.path === last.active) ?? this.tabs[0];
		if (tab) this.activate(tab);
	}
}
