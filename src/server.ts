import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";

import avatars, {
	avatarContentTypes,
	avatarFileRegex,
	type AvatarResult,
	type AvatarUpdate,
} from "./avatars.js";
import {fetchDirect} from "./direct.js";
import {buildUserscript, userscriptVersion} from "./userscript.js";
import {avatarUrlsFrom} from "./presets.js";

/*
 * Server part of the tracker avatars package. Needs The Lounge's advanced
 * package API (it runs only once the admin allowed it). Settings in config.js:
 *
 *   packageConfig: {
 *     "thelounge-tracker-avatars": {
 *       enable: true, ratePerMinute: 5, directPerMinute: 60, refreshDays: 30, notFoundDays: 7,
 *       // The Lounge's address as browsers see it, for the userscript (else
 *       // taken from the request)
 *       publicUrl: "https://irc.example.org",
 *       // Avatar addresses by tracker id, over the built-in ones (presets.ts);
 *       // false turns one off
 *       avatarUrls: {
 *         XYZ: "https://xyz.example/files/img/{nick}.png",
 *         // Public, so the server fetches it itself
 *         ABC: {url: "https://cdn.abc.example/{nick}.{ext}", direct: true},
 *       },
 *     },
 *   },
 *
 * Which IRC networks belong to which tracker comes from The Lounge's `trackers`
 * config; the avatar addresses are this package's (presets.ts, avatarUrls).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const version = (() => {
	try {
		return String(
			JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf-8")).version
		);
	} catch {
		return "0.0.0";
	}
})();

type Network = {
	uuid: string;
	channels: readonly {name: string; type: string}[];
	trackers: readonly {id: string; channels?: string[]}[];
};

type PackageClient = {name: string; networks: readonly Network[]};

// The fork's advanced package API events used here (server/plugins/packages/advanced.ts)
type MessageEvent = {
	client: PackageClient;
	network: Network;
	channel: {name: string; type: string};
	message: {type: string; nick: string; text: string; self: boolean};
};

type SocketEvent = {client: PackageClient; socketId: string};

type Events = {
	message: MessageEvent;
	"socket:connect": SocketEvent;
	"socket:disconnect": SocketEvent;
};

// The parts of Express's request and response the routes use
type RouteRequest = {originalUrl?: string; protocol: string; get(name: string): string | undefined};

type RouteResponse = {
	headersSent: boolean;
	status(code: number): RouteResponse;
	type(contentType: string): RouteResponse;
	send(body: string): RouteResponse;
	setHeader(name: string, value: string): void;
	sendFile(file: string, options: {root: string}, done: (err: unknown) => void): void;
};
type RouteHandler = (req: RouteRequest, res: RouteResponse, rest: string) => void;

type RpcContext = {client: PackageClient; socketId: string};

// The parts of The Lounge's package API used here
type Api = {
	Logger: {info(m: string): void; warn(m: string): void};
	Config: {getPersistentStorageDir(): string};
	Advanced?: {
		version: number;
		events: {on<K extends keyof Events>(name: K, fn: (e: Events[K]) => void): void};
		rpc: {register(name: string, fn: (ctx: RpcContext, args: unknown) => unknown): void};
		push: {
			toUser(user: string, event: string, data: unknown): void;
			toSocket(socketId: string, event: string, data: unknown): void;
		};
		routes: {
			getPublic(path: string, fn: RouteHandler): void;
		};
		users: {list(): PackageClient[]};
		trackers: {
			get(id: string): {id: string; name: string} | null;
		};
		config(): Record<string, unknown>;
	};
};

// What the client module sends: an object, or nothing usable
const argsObject = (args: unknown): Record<string, unknown> | null =>
	args && typeof args === "object" && !Array.isArray(args)
		? (args as Record<string, unknown>)
		: null;

export function onServerStart(api: Api) {
	const adv = api.Advanced;

	if (!adv || adv.version !== 1) {
		api.Logger.warn(
			"Needs The Lounge's advanced package API v1: thelounge packages allow thelounge-tracker-avatars"
		);
		return;
	}

	const settings = (): {
		enable?: boolean;
		ratePerMinute?: number;
		directPerMinute?: number;
		refreshDays?: number;
		notFoundDays?: number;
		publicUrl?: unknown;
		avatarUrls?: unknown;
	} => ({
		enable: true,
		ratePerMinute: 5,
		directPerMinute: 60,
		refreshDays: 30,
		notFoundDays: 7,
		...adv.config(),
	});

	const avatarUrls = () => avatarUrlsFrom(settings().avatarUrls);

	// A network's trackers, marked when they have an avatar address
	const trackersOf = (network: Network) => {
		const urls = avatarUrls();
		return network.trackers.map((t) => ({
			id: t.id,
			channels: t.channels,
			avatars: Boolean(urls[t.id]),
		}));
	};

	avatars.init({
		dir: path.join(api.Config.getPersistentStorageDir(), "cache"),
		deps: {
			settings,
			source: (id) => (adv.trackers.get(id) && avatarUrls()[id]) || null,
			fetchDirect,
			trackersForNetwork: (network) => trackersOf(network),
			log: {info: (m) => api.Logger.info(m), warn: (m) => api.Logger.warn(m)},
		},
		users: () =>
			adv.users.list().map((u) => ({
				name: u.name,
				networks: u.networks,
				emit: (event: "update", data: AvatarUpdate[]) =>
					adv.push.toUser(u.name, event, data),
			})),
	});

	// People who speak are the ones worth looking up
	adv.events.on("message", (e) => {
		if (e.message.self || !["message", "action"].includes(e.message.type)) {
			return;
		}

		avatars.noteSpeaker(
			e.network,
			e.message.nick,
			e.channel.type === "query" ? {query: true} : {channel: e.channel.name}
		);
	});

	adv.events.on("socket:disconnect", (e) => avatars.unregisterFetcher(e.socketId));

	// Avatar addresses the userscript fetches: every user's trackers that need a login
	const userscriptUrls = () => {
		const urls = avatarUrls();
		const used = adv.users
			.list()
			.flatMap((u) => u.networks.flatMap((n) => n.trackers))
			.map((t) => urls[t.id])
			.filter((s) => s && !s.direct)
			.map((s) => s.url);
		return [...new Set(used)];
	};

	// Which of a user's trackers have avatars, and the avatars cached for them
	adv.rpc.register("list", (ctx) => ({
		trackers: [
			...new Set(
				ctx.client.networks.flatMap((n) =>
					trackersOf(n)
						.filter((t) => t.avatars)
						.map((t) => t.id)
				)
			),
		],
		// Names of the ones only a browser with the userscript can fetch
		browserTrackers: [
			...new Set(
				ctx.client.networks.flatMap((n) =>
					n.trackers
						.filter((t) => avatarUrls()[t.id] && !avatarUrls()[t.id].direct)
						.map((t) => adv.trackers.get(t.id)?.name ?? t.id)
				)
			),
		],
		// What the userscript in the browser should be, to tell when it's outdated
		userscriptVersion: userscriptVersion(userscriptUrls(), version),
		avatars: avatars.listFor({networks: ctx.client.networks}),
	}));

	// A browser logged in to a tracker offers to fetch (through the userscript)
	adv.rpc.register("fetcher", (ctx, args) => {
		avatars.registerFetcher(ctx.socketId, ctx.client.name, argsObject(args)?.hosts, (job) =>
			adv.push.toSocket(ctx.socketId, "fetch", job)
		);
		return true;
	});

	adv.rpc.register("part", (ctx, input) => {
		const args = argsObject(input);
		return avatars.handlePart(ctx.socketId, args?.id, args?.data as AvatarResult["data"]);
	});

	adv.rpc.register("result", (ctx, args) => {
		const result = argsObject(args);

		// handleResult checks each field itself
		if (result) {
			avatars.handleResult(ctx.socketId, result as AvatarResult);
		}

		return true;
	});

	// Someone opened a nick: look it up first, or pressed Refresh on their profile
	// (`refresh`): fetch it again. Answers once that's done; false if it wasn't
	adv.rpc.register("want", async (ctx, input) => {
		const args = argsObject(input);

		if (!args || typeof args.network !== "string" || typeof args.nick !== "string") {
			return false;
		}

		const nick = args.nick;
		const network = ctx.client.networks.find((n) => n.uuid === args.network);

		if (!network) {
			return false;
		}

		const chan =
			typeof args.channel === "string"
				? network.channels.find((c) => c.name === args.channel)
				: undefined;
		const scope = !chan
			? undefined
			: chan.type === "query"
				? {query: true}
				: {channel: chan.name};

		const refresh = args.refresh === true;
		const trackers = avatars.trackersFor(network, scope);

		await Promise.all(
			trackers.map((tracker) => {
				avatars.want(tracker, nick, 1, refresh);
				return avatars.settled(tracker, nick, refresh);
			})
		);

		return !refresh || !trackers.some((tracker) => avatars.isLookingUp(tracker, nick));
	});

	// Public routes (no Lounge login): the images and the userscript
	// The cached images: unguessable names that change with the image
	adv.routes.getPublic("img", (req, res, file) => {
		if (!avatars.enabled || !avatarFileRegex.test(file)) {
			res.status(404).send("Not found");
			return;
		}

		res.setHeader("Content-Type", avatarContentTypes[file.slice(file.lastIndexOf(".") + 1)]);
		res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
		res.sendFile(file, {root: avatars.getDir()}, (err) => {
			if (err && !res.headersSent) {
				// Neither the image type nor the year-long caching set above
				res.setHeader("Cache-Control", "no-store");
				res.status(404).type("text/plain").send("Not found");
			}
		});
	});

	// The userscript, made for this Lounge and its trackers
	adv.routes.getPublic("userscript.user.js", (req, res) => {
		const configured = settings().publicUrl;
		const base = String(req.originalUrl || "").split("/packages/")[0];
		const origin =
			typeof configured === "string" && configured
				? configured
				: `${req.protocol}://${req.get("host")}${base}`;
		const script = buildUserscript({
			origin,
			avatarUrls: userscriptUrls(),
			version,
			scriptUrl: `${origin.replace(/\/+$/, "")}/packages/thelounge-tracker-avatars/x/userscript.user.js`,
		});

		if (!script) {
			res.status(404)
				.type("text/plain")
				.send(
					"None of your trackers need the userscript, or the Lounge's address couldn't be told."
				);
			return;
		}

		res.setHeader("Cache-Control", "no-store");
		res.type("text/javascript").send(script);
	});
}
