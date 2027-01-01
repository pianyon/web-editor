type Props = Record<string, unknown>;

/** 文字列は必ずテキストとして入るため、ファイル名などをそのまま渡せる */
export function h<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Props = {},
	...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(props)) {
		if (v === undefined || v === false) continue;
		if (k.startsWith("on")) el.addEventListener(k.slice(2), v as EventListener);
		else if (k === "class") el.className = String(v);
		else if (k in el && k !== "list") (el as unknown as Props)[k] = v;
		else el.setAttribute(k, v === true ? "" : String(v));
	}
	el.append(...children);
	return el;
}

const ICONS = {
	menu: "M4 7h16M4 12h16M4 17h16",
	more: "M5 12h.01M12 12h.01M19 12h.01",
	search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16.2 16.2 21 21",
	file: "M6 3h8l4 4v14H6zM14 3v4h4",
	folder: "M3 6h6l2 2h10v11H3z",
	lock: "M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3",
	close: "M7 7l10 10M17 7 7 17",
	plus: "M12 5v14M5 12h14",
	refresh: "M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5",
};

export function icon(name: keyof typeof ICONS): SVGSVGElement {
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS(ns, "path");
	path.setAttribute("d", ICONS[name]);
	svg.append(path);
	return svg;
}

let toastTimer = 0;
export function toast(message: string, isError = false) {
	document.querySelector(".toast")?.remove();
	clearTimeout(toastTimer);
	const el = h(
		"div",
		{
			class: isError ? "toast error" : "toast",
			role: isError ? "alert" : "status",
		},
		message,
	);
	// モーダル表示中は、その中に置かないと背面に隠れる
	const host =
		[...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body;
	host.append(el);
	toastTimer = window.setTimeout(() => el.remove(), isError ? 6000 : 2500);
}

export const fail = (e: unknown) => {
	if ((e as { code?: string }).code !== "login_required")
		toast(e instanceof Error ? e.message : String(e), true);
};

/** 中身を組み立てて表示し、閉じたときの値を返す */
export function modal<T>(
	title: string,
	build: (close: (value: T | null) => void) => (Node | string)[],
	cls = "",
): Promise<T | null> {
	return new Promise((resolve) => {
		let result: T | null = null;
		const dialog = h("dialog", { class: cls, "aria-label": title });
		const close = (value: T | null) => {
			result = value;
			dialog.close();
		};
		dialog.append(h("h2", {}, title), ...build(close));
		dialog.addEventListener("click", (e) => {
			if (e.target === dialog) close(null);
		});
		dialog.addEventListener("close", () => {
			dialog.remove();
			resolve(result);
		});
		document.body.append(dialog);
		dialog.showModal();
	});
}

export interface Choice<T> {
	label: string;
	value: T;
	danger?: boolean;
	hint?: string;
}

export const choose = <T>(title: string, choices: Choice<T>[], message = "") =>
	modal<T>(title, (close) => [
		...(message ? [h("p", {}, message)] : []),
		h(
			"div",
			{ class: "choices" },
			...choices.map((c) =>
				h(
					"button",
					{ class: c.danger ? "danger" : "", onclick: () => close(c.value) },
					c.label,
					...(c.hint ? [h("small", {}, c.hint)] : []),
				),
			),
		),
		h("button", { class: "quiet", onclick: () => close(null) }, "キャンセル"),
	]);

export const ask = (
	title: string,
	label: string,
	value = "",
	action = "OK",
	selectStem = false,
) =>
	modal<string>(title, (close) => {
		const input = h("input", {
			value,
			"aria-label": label,
			autocapitalize: "off",
			autocomplete: "off",
			spellcheck: false,
		});
		input.setAttribute("autocorrect", "off");
		setTimeout(() => {
			input.focus();
			const name = value.lastIndexOf("/") + 1;
			const dot = value.lastIndexOf(".");
			input.setSelectionRange(
				name,
				selectStem && dot > name ? dot : value.length,
			);
		});
		return [
			h(
				"form",
				{
					onsubmit: (e: Event) => {
						e.preventDefault();
						if (input.value.trim()) close(input.value.trim());
					},
				},
				h("label", {}, label, input),
				h(
					"div",
					{ class: "row" },
					h(
						"button",
						{ type: "button", class: "quiet", onclick: () => close(null) },
						"キャンセル",
					),
					h("button", { class: "primary" }, action),
				),
			),
		];
	});
