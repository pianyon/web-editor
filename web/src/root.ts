const ROOT_KEY = "root";
const OPEN_PREFIX = "open-tabs:";

/** 編集対象のルート。オフラインで開いたときは、前回のものを使う */
let root = localStorage.getItem(ROOT_KEY) ?? "";

export const currentRoot = () => root;
export function setRoot(value: string) {
	root = value;
	localStorage.setItem(ROOT_KEY, value);
}

// ルートを切り替えても、同じ相対パスの別ファイルと混ざらないようにする
const draftPrefix = () => `${root}\0`;
export const draftKey = (path: string) => draftPrefix() + path;
export const draftPaths = (keys: string[]) =>
	keys
		.filter((k) => k.startsWith(draftPrefix()))
		.map((k) => k.slice(draftPrefix().length));

export const openTabsKey = () => OPEN_PREFIX + root;
export function forgetOpenTabs() {
	for (const key of Object.keys(localStorage))
		if (key.startsWith(OPEN_PREFIX)) localStorage.removeItem(key);
}
