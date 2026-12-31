/*
 * Client part of the tracker avatars package (The Lounge client module API v1,
 * with the advanced package API for rpc/push).
 *
 * 1. Gives the cached pictures to the Lounge (api.avatars), for every network
 *    of the tracker they're from. It, or the theme, shows them.
 * 2. Relays the server's fetch jobs to the userscript (served by this package
 *    from your Lounge) and sends back what it fetched.
 * 3. Opening a nick asks the server to look it up first, Refresh on a profile
 *    to fetch it again whatever the cache says, and your own nick
 *    on each network is looked up too, for themes that show who you are.
 */

const partBytes = 512 * 1024;
const imagePath = /^packages\/thelounge-tracker-avatars\/x\/img\/[a-f0-9]{32}\.(png|jpg|gif|webp)$/;

export default function setup(api) {
	if (!api.avatars) {
		// eslint-disable-next-line no-console -- no logger in the browser
		console.warn("Tracker avatars: needs a Lounge with api.avatars");
		return;
	}

	const {view} = api;
	const {h, reactive, watch} = api.vue;
	// For the userscript's place in the settings
	const userscript = reactive({
		trackers: [],
		installed: false,
		version: "", // of the installed one; ones before 0.2.0 don't tell
		latest: "",
		copied: "",
	});
	const outdated = () =>
		userscript.installed && !!userscript.latest && userscript.version !== userscript.latest;
	const avatars = new Map(); // tracker id → nick (lowercased) → url
	let avatarTrackers = new Set(); // ids of trackers with avatars (from the server)

	const hasAvatars = (network) => network.trackers.some((t) => avatarTrackers.has(t.id));

	// The entries for the networks of one tracker
	const entriesOf = (tracker, pictures) =>
		view.networks
			.filter((network) => network.trackers.some((t) => t.id === tracker))
			.flatMap((network) =>
				pictures.map(([nick, url]) => ({network: network.uuid, nick, url}))
			);

	function showAll() {
		api.avatars.clear();

		for (const [tracker, pictures] of avatars) {
			api.avatars.set(entriesOf(tracker, [...pictures]));
		}
	}

	function apply(updates) {
		if (!Array.isArray(updates)) {
			return;
		}

		const changed = new Map(); // tracker id → [nick, url][]

		for (const u of updates) {
			if (!u || typeof u.tracker !== "string" || typeof u.nick !== "string") {
				continue;
			}

			const url = typeof u.url === "string" && imagePath.test(u.url) ? u.url : null;
			const nick = u.nick.toLowerCase();

			if (!avatars.has(u.tracker)) {
				avatars.set(u.tracker, new Map());
			}

			if (!changed.has(u.tracker)) {
				changed.set(u.tracker, []);
			}

			if (url) {
				avatars.get(u.tracker).set(nick, url);
			} else {
				avatars.get(u.tracker).delete(nick);
			}

			changed.get(u.tracker).push([nick, url]);
		}

		for (const [tracker, pictures] of changed) {
			api.avatars.set(entriesOf(tracker, pictures));
		}
	}

	api.onPush("update", apply);

	// Networks came or went, or the trackers on them changed
	watch(
		() =>
			view.networks
				.map((n) => `${n.uuid}:${n.trackers.map((t) => t.id).join(",")}`)
				.join("|"),
		showAll
	);

	// --- Fetcher bridge to the userscript ---

	let fetcherHosts = null;
	const pendingJobs = new Map();

	const offerFetcher = () => {
		if (fetcherHosts && api.socketConnected()) {
			api.rpc("fetcher", {hosts: fetcherHosts}).catch(() => {});
		}
	};

	// Your own nick on each network with an avatar tracker
	const wantOwn = () => {
		for (const network of view.networks) {
			if (hasAvatars(network)) {
				api.rpc("want", {network: network.uuid, nick: network.nick}).catch(() => {});
			}
		}
	};

	// Which trackers have avatars, and everything cached for them
	const loadList = () =>
		api.rpc("list").then(
			(list) => {
				avatarTrackers = new Set(Array.isArray(list?.trackers) ? list.trackers : []);
				userscript.trackers = Array.isArray(list?.browserTrackers)
					? list.browserTrackers.filter((name) => typeof name === "string")
					: [];
				userscript.latest =
					typeof list?.userscriptVersion === "string" ? list.userscriptVersion : "";
				avatars.clear();
				api.avatars.clear();
				apply(list?.avatars);
				wantOwn();
			},
			() => {}
		);

	// A new nick or network: look it up as well
	watch(
		() => view.networks.map((n) => `${n.uuid}:${n.nick}`).join("|"),
		() => {
			if (api.socketConnected()) {
				wantOwn();
			}
		}
	);

	api.onInit(() => {
		loadList();
		offerFetcher();
	});

	const parseDetail = (e) => {
		try {
			const parsed = typeof e.detail === "string" ? JSON.parse(e.detail) : null;
			return parsed && typeof parsed === "object" ? parsed : null;
		} catch {
			return null;
		}
	};

	window.addEventListener("tl-avatar-fetcher-ready", (e) => {
		const d = parseDetail(e);

		if (d && Array.isArray(d.hosts)) {
			fetcherHosts = d.hosts.filter((h) => typeof h === "string").slice(0, 16);
			userscript.installed = true;
			userscript.version = typeof d.version === "string" ? d.version : "";
			offerFetcher();
		}
	});

	window.addEventListener("tl-avatar-result", (e) => {
		const d = parseDetail(e);

		if (d && typeof d.id === "string") {
			pendingJobs.get(d.id)?.(d);
		}
	});

	// In case the userscript loaded first
	window.dispatchEvent(new CustomEvent("tl-avatar-fetcher-ping"));

	const dataUrlToArrayBuffer = (dataUrl) => {
		const comma = dataUrl.indexOf(",");

		if (
			!dataUrl.startsWith("data:") ||
			comma < 0 ||
			!dataUrl.slice(0, comma).endsWith(";base64")
		) {
			return undefined;
		}

		const bin = atob(dataUrl.slice(comma + 1));
		const bytes = new Uint8Array(bin.length);

		for (let i = 0; i < bin.length; i++) {
			bytes[i] = bin.charCodeAt(i);
		}

		return bytes.buffer;
	};

	api.onPush("fetch", async (job) => {
		if (!fetcherHosts || !job || typeof job.id !== "string" || typeof job.url !== "string") {
			return;
		}

		const result = await new Promise((resolve) => {
			const timer = setTimeout(() => resolve({status: 0}), 45000);
			pendingJobs.set(job.id, (r) => {
				clearTimeout(timer);
				resolve(r);
			});
			window.dispatchEvent(
				new CustomEvent("tl-avatar-fetch", {
					detail: JSON.stringify({
						id: job.id,
						url: job.url,
						ifModifiedSince: job.ifModifiedSince,
					}),
				})
			);
		});
		pendingJobs.delete(job.id);

		const str = (v) => (typeof v === "string" ? v.slice(0, 2048) : undefined);
		const dataUrl = typeof result.dataUrl === "string" ? result.dataUrl : "";
		let data = dataUrl ? dataUrlToArrayBuffer(dataUrl) : undefined;

		// A message to The Lounge can be 1 MB at most
		if (data && data.byteLength > partBytes) {
			try {
				for (let at = 0; at < data.byteLength; at += partBytes) {
					const part = data.slice(at, at + partBytes);

					if ((await api.rpc("part", {id: job.id, data: part})) !== true) {
						return;
					}
				}
			} catch {
				return; // The server gives the job out again
			}

			data = undefined;
		}

		api.rpc("result", {
			id: job.id,
			status: Number(result.status) || 0,
			contentType: str(result.contentType),
			lastModified: str(result.lastModified),
			finalUrl: str(result.finalUrl),
			data,
		}).catch(() => {});
	});

	// --- Settings → Trackers: the userscript ---

	const userscriptUrl = "packages/thelounge-tracker-avatars/x/userscript.user.js";

	// Behind a proxy with its own login, a userscript manager can't download the
	// script to install it; this page can
	const copyUserscript = async () => {
		try {
			const res = await fetch(userscriptUrl, {cache: "no-store"});
			const text = await res.text();

			if (!res.ok || !text.startsWith("// ==UserScript==")) {
				throw new Error("not the userscript");
			}

			await navigator.clipboard.writeText(text);
			userscript.copied = "Copied";
		} catch {
			userscript.copied = "Couldn't copy";
		}

		setTimeout(() => (userscript.copied = ""), 2500);
	};

	if (api.has("slot:settings.trackers")) {
		api.slots.register("settings.trackers", {
			name: "TrackerAvatarsUserscript",
			setup: () => () =>
				userscript.trackers.length === 0
					? null
					: h("section", {class: "setting-section"}, [
							h("h2", {class: "setting-section-title"}, "Profile pictures"),
							h("div", {class: "setting-section-body"}, [
								h("div", {class: "setting-row"}, [
									h("div", {class: "setting-row-text"}, [
										h("div", {class: "setting-row-label"}, "Userscript"),
										h(
											"div",
											{class: "setting-row-description"},
											outdated()
												? "Update available. If you pasted it, paste the new copy over it."
												: userscript.installed
													? `Installed in this browser. Stay logged in to ${userscript.trackers.join(", ")}.`
													: `Fetches pictures from ${userscript.trackers.join(", ")} through your login there. Needs Tampermonkey or Violentmonkey.`
										),
									]),
									h("div", {class: "ui-row-actions"}, [
										h(
											"button",
											{
												type: "button",
												class: "btn btn-small",
												title: "To paste into a new script, if Install shows only text",
												"aria-live": "polite",
												onClick: copyUserscript,
											},
											userscript.copied || "Copy"
										),
										h(
											"a",
											{
												class: "btn btn-small",
												href: userscriptUrl,
												target: "_blank",
												rel: "noopener",
											},
											outdated()
												? "Update"
												: userscript.installed
													? "Reinstall"
													: "Install"
										),
									]),
								]),
							]),
						]),
		});
	}

	// --- Opening a nick: look it up first ---

	const want = ({nick, network, channel}, refresh) => {
		if (!network || !hasAvatars(network)) {
			return undefined;
		}

		return api
			.rpc("want", {network: network.uuid, nick, channel: channel?.name, refresh})
			.catch(() => {});
	};

	api.hooks.register("nick.open", (opened) => {
		const done = want(opened, false);

		if (done) {
			// Themes can show it's on its way
			api.avatars.loading?.(opened.network.uuid, opened.nick, done);
		}
	});

	// Refresh on their profile: fetch the picture again, whatever the cache says
	if (api.has("hook:profile.refresh")) {
		api.hooks.register("profile.refresh", (opened) => want(opened, true));
	}
}
