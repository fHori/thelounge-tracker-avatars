/**
 * The userscript, made for one Lounge: it runs only on that Lounge's address
 * (@match) and may only fetch the avatar addresses of its trackers (@connect
 * and the allowed prefixes inside). Served by the package, so it follows the
 * trackers in config.js; reinstall it when they change.
 */

export type UserscriptOptions = {
	// The Lounge's address as the browser sees it, e.g. "https://irc.example.org/lounge"
	origin: string;
	// Avatar addresses with {nick}, e.g. "https://seedpool.org/authenticated-images/user-avatars/{nick}"
	avatarUrls: string[];
	version: string;
	// Where the script is served, so the userscript manager can update it
	scriptUrl?: string;
};

// Only characters that can't break out of the metadata block or the JS string
const safeOrigin = /^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?(\/[a-zA-Z0-9._~/-]*)?$/;

/** Hosts and fixed address prefixes of the avatar addresses (the part before {nick}). */
export function fetchRules(avatarUrls: string[]) {
	const hosts = new Set<string>();
	const prefixes = new Set<string>();

	for (const raw of avatarUrls) {
		const prefix = raw.slice(0, raw.indexOf("{nick}"));

		try {
			const url = new URL(prefix);

			if (url.protocol === "https:" && /^[a-zA-Z0-9.-]+$/.test(url.hostname)) {
				hosts.add(url.hostname);
				prefixes.add(url.href);
			}
		} catch {
			// not an address: skipped
		}
	}

	return {hosts: [...hosts].sort(), prefixes: [...prefixes].sort()};
}

/**
 * The version a script for these addresses has, on any Lounge address. It ends in
 * a hash of the script, so it changes with the trackers and with the code.
 */
export function userscriptVersion(avatarUrls: string[], version: string): string | null {
	const script = render({origin: "https://lounge.example", avatarUrls, version: ""});

	if (!script) {
		return null;
	}

	let hash = 0;

	for (const c of script) {
		hash = (hash * 31 + c.charCodeAt(0)) % 1000000007;
	}

	return `${version}.${hash}`;
}

export function buildUserscript(options: UserscriptOptions): string | null {
	const version = userscriptVersion(options.avatarUrls, options.version);
	return version && render({...options, version});
}

function render(options: UserscriptOptions): string | null {
	const origin = options.origin.replace(/\/+$/, "");

	if (!safeOrigin.test(origin)) {
		return null;
	}

	const {hosts, prefixes} = fetchRules(options.avatarUrls);

	if (hosts.length === 0) {
		return null;
	}

	const scriptUrl =
		options.scriptUrl && safeOrigin.test(options.scriptUrl.replace(/\.user\.js$/, ""))
			? options.scriptUrl
			: null;

	const meta = [
		"// ==UserScript==",
		"// @name         Tracker avatars for The Lounge",
		`// @namespace    ${origin}`,
		`// @version      ${options.version}`,
		"// @description  Lets your Lounge fetch tracker profile pictures through your own tracker login. The server decides what to fetch, keeps it slow and caches the images.",
		`// @match        ${origin}/*`,
		...hosts.map((h) => `// @connect      ${h}`),
		...(scriptUrl ? [`// @updateURL    ${scriptUrl}`, `// @downloadURL  ${scriptUrl}`] : []),
		"// @grant        GM_xmlhttpRequest",
		"// @run-at       document-idle",
		"// @noframes",
		"// ==/UserScript==",
	].join("\n");

	return `${meta}

/*
 * Made by your Lounge for ${JSON.stringify(origin).slice(1, -1)}. It only fetches avatar
 * addresses of the trackers your Lounge knows, at most one every 10 seconds, and only
 * on your Lounge's pages. Reinstall it from your Lounge when its trackers change.
 */

(() => {
	"use strict";

	if (!document.querySelector('meta[name="application-name"][content="The Lounge"]')) {
		return;
	}

	const VERSION = ${JSON.stringify(options.version)};
	const HOSTS = ${JSON.stringify(hosts)};
	const ALLOWED_PREFIXES = ${JSON.stringify(prefixes)};
	const MIN_GAP_MS = 10000;
	const MAX_BYTES = 3 * 1024 * 1024;

	let lastFetchAt = 0;

	const send = (name, payload) =>
		window.dispatchEvent(new CustomEvent(name, {detail: JSON.stringify(payload)}));
	const announce = () => send("tl-avatar-fetcher-ready", {hosts: HOSTS, version: VERSION});

	const header = (raw, name) => {
		const m = new RegExp("^" + name + ":\\\\s*(.*)$", "im").exec(raw || "");
		return m ? m[1].trim() : "";
	};

	const blobToDataUrl = (blob) =>
		new Promise((resolve) => {
			const r = new FileReader();
			r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
			r.onerror = () => resolve("");
			r.readAsDataURL(blob);
		});

	window.addEventListener("tl-avatar-fetcher-ping", announce);

	window.addEventListener("tl-avatar-fetch", (e) => {
		let job;

		try {
			job = JSON.parse(e.detail);
		} catch {
			return;
		}

		if (!job || typeof job.id !== "string" || typeof job.url !== "string") {
			return;
		}

		const reply = (r) => send("tl-avatar-result", {id: job.id, ...r});

		if (!ALLOWED_PREFIXES.some((p) => job.url.startsWith(p)) || job.url.length > 512) {
			return reply({status: 0});
		}

		const now = Date.now();

		if (now - lastFetchAt < MIN_GAP_MS) {
			return reply({status: 0});
		}

		lastFetchAt = now;

		const headers = {};

		if (typeof job.ifModifiedSince === "string" && job.ifModifiedSince.length < 64) {
			headers["If-Modified-Since"] = job.ifModifiedSince;
		}

		GM_xmlhttpRequest({
			method: "GET",
			url: job.url,
			headers,
			responseType: "blob",
			timeout: 30000,
			onload: async (res) => {
				const contentType = header(res.responseHeaders, "content-type");
				const result = {
					status: res.status,
					contentType,
					lastModified: header(res.responseHeaders, "last-modified"),
					finalUrl: res.finalUrl || job.url,
				};

				if (res.status === 200 && /^image\\//i.test(contentType) && res.response && res.response.size <= MAX_BYTES) {
					result.dataUrl = await blobToDataUrl(res.response);
				}

				reply(result);
			},
			onerror: () => reply({status: 0}),
			ontimeout: () => reply({status: 0}),
		});
	});

	announce();
})();
`;
}
