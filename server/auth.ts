import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errno, HttpError } from "./errors.ts";

const N = 2 ** 16;
const R = 8;
export const SESSION_MS = 30 * 24 * 3600 * 1000;
export const MIN_PASSWORD = 10;

interface Stored {
	salt: string;
	hash: string;
}
interface Session {
	expires: number;
	pw: string;
}

const derive = (password: string, salt: Buffer) =>
	new Promise<Buffer>((ok, ng) =>
		scrypt(
			password.normalize("NFC"),
			salt,
			32,
			{ N, r: R, p: 1, maxmem: 256 * N * R },
			(e, k) => (e ? ng(e) : ok(k)),
		),
	);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export function writePrivate(file: string, value: unknown) {
	const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
	renameSync(tmp, file);
}

export function readJson<T>(file: string): T | null {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch (e) {
		if (errno(e) === "ENOENT") return null;
		throw new Error(`${file} を読み込めません`, { cause: e });
	}
}

export class Auth {
	private authFile: string;
	private sessionFile: string;
	private sessions: Map<string, Session>;
	private failures = 0;
	private blockedUntil = 0;
	private tail: Promise<unknown> = Promise.resolve();
	private now: () => number;

	constructor(dataDir: string, now: () => number = Date.now) {
		mkdirSync(dataDir, { recursive: true, mode: 0o700 });
		chmodSync(dataDir, 0o700);
		this.authFile = join(dataDir, "auth.json");
		this.sessionFile = join(dataDir, "sessions.json");
		this.now = now;
		this.sessions = new Map(
			Object.entries(readJson<Record<string, Session>>(this.sessionFile) ?? {}),
		);
	}

	private stored() {
		return readJson<Stored>(this.authFile);
	}
	get configured() {
		return this.stored() !== null;
	}

	async setPassword(password: string) {
		if (password.length < MIN_PASSWORD)
			throw new Error(`パスワードは${MIN_PASSWORD}文字以上にしてください`);
		const salt = randomBytes(16);
		writePrivate(this.authFile, {
			salt: salt.toString("hex"),
			hash: (await derive(password, salt)).toString("hex"),
		});
	}

	/** 並列に試して回数制限をすり抜けられないよう、1件ずつ検証する */
	login(password: unknown): Promise<string> {
		const run = this.tail.then(() => this.tryLogin(password));
		this.tail = run.catch(() => {});
		return run;
	}

	private async tryLogin(password: unknown): Promise<string> {
		const wait = this.blockedUntil - this.now();
		if (wait > 0) {
			throw new HttpError(
				429,
				"throttled",
				`失敗が続いたため、${Math.ceil(wait / 1000)}秒後に試してください`,
			);
		}
		const stored = this.stored();
		if (!stored)
			throw new HttpError(
				503,
				"no_password",
				"サーバーでパスワードが未設定です（npm run password）",
			);
		if (typeof password !== "string" || password.length > 1024) {
			throw new HttpError(400, "bad_request", "リクエストが不正です");
		}
		const key = await derive(password, Buffer.from(stored.salt, "hex"));
		if (!timingSafeEqual(key, Buffer.from(stored.hash, "hex"))) {
			if (++this.failures >= 5) {
				this.blockedUntil =
					this.now() + Math.min(30_000 * 2 ** (this.failures - 5), 900_000);
			}
			throw new HttpError(401, "wrong_password", "パスワードが違います");
		}
		this.failures = 0;
		const token = randomBytes(32).toString("base64url");
		this.sessions.set(sha(token), {
			expires: this.now() + SESSION_MS,
			pw: sha(stored.hash),
		});
		this.persist();
		return token;
	}

	/** パスワード変更後は、変更前に発行したセッションを無効とみなす */
	check(token: string | undefined): boolean {
		const session = token ? this.sessions.get(sha(token)) : undefined;
		if (!session || session.expires <= this.now()) return false;
		const stored = this.stored();
		return stored !== null && session.pw === sha(stored.hash);
	}

	logout(token: string | undefined) {
		if (token && this.sessions.delete(sha(token))) this.persist();
	}

	private persist() {
		for (const [k, s] of this.sessions)
			if (s.expires <= this.now()) this.sessions.delete(k);
		writePrivate(this.sessionFile, Object.fromEntries(this.sessions));
	}
}
