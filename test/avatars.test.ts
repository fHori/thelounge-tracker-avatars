import {afterEach, beforeEach, describe, expect, it} from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

import avatars, {
	AvatarJob,
	AvatarResult,
	AvatarUpdate,
	avatarLimits,
	type Deps,
} from "../src/avatars.js";
import {type DirectJob} from "../src/direct.js";

type Tracker = {
	name: string;
	network: string;
	avatarUrl?: string;
	direct?: boolean;
	channels?: string[];
};

const png = Buffer.concat([
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
	Buffer.alloc(64, 1),
]);
const png2 = Buffer.concat([
	Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
	Buffer.alloc(64, 2),
]);

// A network as the package API shows it, named by its host here
const net = (host: string) => ({uuid: host, channels: [], trackers: []});

describe("Avatars", function () {
	let dir: string;
	let now: number;
	let trackers: Record<string, Tracker>;
	let deps: Deps;
	let settings: {
		enable: boolean;
		ratePerMinute: number;
		refreshDays: number;
		notFoundDays: number;
	};
	let jobs: {socket: string; job: AvatarJob}[];
	let updates: AvatarUpdate[][];
	let directJobs: DirectJob[];
	let directAnswer: Omit<AvatarResult, "id">;

	const user = {
		name: "alice",
		networks: [net("irc.seedpool.org")],
		emit: (_event: "update", data: AvatarUpdate[]) => updates.push(data),
	};
	const stranger = {
		name: "bob",
		networks: [net("irc.example.org")],
		emit() {
			throw new Error("bob has no Seedpool network");
		},
	};

	const register = (socket = "s1", name = "alice", hosts: unknown = ["seedpool.org"]) =>
		avatars.registerFetcher(socket, name, hosts, (job) => jobs.push({socket, job}));

	const tick = (advanceMs = 0) => {
		now += advanceMs;
		avatars.tick();
	};

	beforeEach(function () {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "avatars-test-"));
		now = 1_800_000_000_000;
		jobs = [];
		updates = [];
		directJobs = [];
		directAnswer = {status: 404};
		trackers = {
			SP: {
				name: "Seedpool",
				network: "irc.seedpool.org",
				avatarUrl: "https://seedpool.org/authenticated-images/user-avatars/{nick}",
			},
			NOAV: {name: "No avatars", network: "irc.example.org"},
		};
		settings = {enable: true, ratePerMinute: 5, refreshDays: 30, notFoundDays: 7};

		// What The Lounge's package API gives the package
		deps = {
			settings: () => settings,
			source(id) {
				const t = trackers[id];
				return t?.avatarUrl ? {url: t.avatarUrl, direct: t.direct} : null;
			},
			fetchDirect(job) {
				directJobs.push(job);
				return Promise.resolve({id: job.id, ...directAnswer});
			},
			trackersForNetwork: (network) =>
				Object.entries(trackers)
					.filter(([, t]) => t.network === network.uuid)
					.map(([id, t]) => ({id, channels: t.channels, avatars: Boolean(t.avatarUrl)})),
			log: {info() {}, warn() {}},
		};

		avatars.init({dir, deps, now: () => now, tick: false, users: () => [user, stranger]});
	});

	afterEach(function () {
		avatars.stop();
		avatars.unregisterFetcher("s1");
		avatars.unregisterFetcher("s2");
		fs.rmSync(dir, {recursive: true, force: true});
	});

	it("queues people who speak, only on networks of a tracker with avatars", function () {
		avatars.noteSpeaker(net("irc.seedpool.org"), "Juniper", {channel: "#seedpool"});
		avatars.noteSpeaker(net("irc.example.org"), "Someone", {channel: "#example"});
		expect(avatars.getQueue().map((j) => j.nick)).to.deep.equal(["Juniper"]);
	});

	it("counts private messages only for trackers that cover the whole network", function () {
		avatars.noteSpeaker(net("irc.seedpool.org"), "PmUser", {query: true});
		expect(avatars.getQueue().map((j) => j.nick)).to.deep.equal(["PmUser"]);

		trackers.SP.channels = ["#seedpool"];
		avatars.noteSpeaker(net("irc.seedpool.org"), "PmOther", {query: true});
		avatars.noteSpeaker(net("irc.seedpool.org"), "Elsewhere", {channel: "#other"});
		avatars.noteSpeaker(net("irc.seedpool.org"), "InChannel", {channel: "#SeedPool"});
		expect(avatars.getQueue().map((j) => j.nick)).to.deep.equal(["PmUser", "InChannel"]);
	});

	it("ignores odd nicks", function () {
		avatars.want("SP", "has space", 0);
		avatars.want("SP", "a".repeat(avatarLimits.maxNickLength + 1), 0);
		avatars.want("SP", "", 0);
		expect(avatars.getQueue()).to.have.length(0);
	});

	it("hands out jobs only to a fetcher of a user on the tracker's network, within the rate", function () {
		avatars.want("SP", "Juniper", 0);
		avatars.want("SP", "Hori", 0);

		tick();
		expect(jobs).to.have.length(0); // no fetcher yet

		register("s2", "bob");
		tick();
		expect(jobs).to.have.length(0); // bob isn't on Seedpool

		register("s1", "alice", ["example.org"]);
		tick();
		expect(jobs).to.have.length(0); // can't reach seedpool.org

		register("s1", "alice");
		tick();
		expect(jobs).to.have.length(1);
		expect(jobs[0].job.url).to.equal(
			"https://seedpool.org/authenticated-images/user-avatars/Juniper"
		);

		// Answer it, then the next one waits for the rate interval (12 s at 5/min)
		avatars.handleResult("s1", {id: jobs[0].job.id, status: 404});
		tick(11_000);
		expect(jobs).to.have.length(1);
		tick(1_000);
		expect(jobs).to.have.length(2);
		expect(jobs[1].job.url).to.match(/Hori$/);
	});

	it("puts nicks someone opened ahead of speakers", function () {
		avatars.want("SP", "Speaker", 0);
		now += 1;
		avatars.want("SP", "Opened", 1);
		register();
		tick();
		expect(jobs[0].job.url).to.match(/Opened$/);
	});

	it("stores an image, tells users on the tracker's network, and serves it from the cache", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s1", {
			id: jobs[0].job.id,
			status: 200,
			contentType: "image/png",
			lastModified: "Wed, 28 Jan 2026 22:07:56 GMT",
			data: png,
		});

		const entry = avatars.getEntry("SP", "juniper");
		expect(entry?.status).to.equal("ok");
		expect(fs.readFileSync(path.join(dir, entry!.file!))).to.deep.equal(png);
		expect(updates).to.deep.equal([
			[
				{
					tracker: "SP",
					nick: "juniper",
					url: `packages/thelounge-tracker-avatars/x/img/${entry!.file}`,
				},
			],
		]);
		expect(avatars.listFor(user)).to.deep.equal([
			{
				tracker: "SP",
				nick: "juniper",
				url: `packages/thelounge-tracker-avatars/x/img/${entry!.file}`,
			},
		]);
		expect(avatars.listFor(stranger)).to.deep.equal([]);
	});

	it("ignores results from another socket", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s2", {id: jobs[0].job.id, status: 200, data: png});
		expect(avatars.getEntry("SP", "Juniper")).to.equal(undefined);
	});

	it("doesn't look up a cached avatar again until it's due, then asks whether it changed", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s1", {
			id: jobs[0].job.id,
			status: 200,
			lastModified: "LM1",
			data: png,
		});

		tick(60_000);
		avatars.want("SP", "Juniper", 0);
		expect(avatars.getQueue()).to.have.length(0);

		now += 31 * 24 * 3600 * 1000;
		avatars.want("SP", "Juniper", 0);
		tick();
		expect(jobs[1].job.ifModifiedSince).to.equal("LM1");

		const fetchedBefore = avatars.getEntry("SP", "Juniper")!.fetchedAt;
		avatars.handleResult("s1", {id: jobs[1].job.id, status: 304});
		expect(avatars.getEntry("SP", "Juniper")!.fetchedAt).to.be.greaterThan(fetchedBefore);
	});

	it("replaces the file when the avatar changed", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s1", {id: jobs[0].job.id, status: 200, data: png});
		const first = avatars.getEntry("SP", "Juniper")!.file!;

		now += 31 * 24 * 3600 * 1000;
		avatars.want("SP", "Juniper", 1);
		tick();
		avatars.handleResult("s1", {id: jobs[1].job.id, status: 200, data: png2});
		const second = avatars.getEntry("SP", "Juniper")!.file!;

		expect(second).to.not.equal(first);
		expect(fs.existsSync(path.join(dir, second))).to.equal(true);
	});

	it("remembers that a user has no avatar", function () {
		avatars.want("SP", "Nobody", 1);
		register();
		tick();
		avatars.handleResult("s1", {id: jobs[0].job.id, status: 404});
		expect(avatars.getEntry("SP", "Nobody")?.status).to.equal("none");

		now += 6 * 24 * 3600 * 1000;
		avatars.want("SP", "Nobody", 0);
		expect(avatars.getQueue()).to.have.length(0);

		now += 2 * 24 * 3600 * 1000;
		avatars.want("SP", "Nobody", 0);
		expect(avatars.getQueue()).to.have.length(1);
	});

	it("rejects things that aren't images, and images that are too big", function () {
		avatars.want("SP", "Text", 1);
		avatars.want("SP", "Huge", 1);
		register();
		tick();
		avatars.handleResult("s1", {
			id: jobs[0].job.id,
			status: 200,
			contentType: "image/png",
			data: Buffer.from("<svg/>"),
		});
		tick(12_000);
		const huge = Buffer.concat([png, Buffer.alloc(avatarLimits.maxBytes)]);
		avatars.handleResult("s1", {
			id: jobs[1].job.id,
			status: 200,
			contentType: "image/png",
			data: huge,
		});

		expect(avatars.getEntry("SP", "Text")?.status).to.equal("none");
		expect(avatars.getEntry("SP", "Huge")?.status).to.equal("none");
		expect(
			fs.readdirSync(dir).filter((f) => !["secret", "index.json"].includes(f))
		).to.deep.equal([]);
	});

	it("takes a big image in parts, from the browser that fetches it only", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		const {id} = jobs[0].job;
		const big = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]);
		const half = big.length / 2;

		expect(avatars.handlePart("s2", id, big.subarray(0, half))).to.equal(false);
		expect(avatars.handlePart("s1", id, big.subarray(0, half))).to.equal(true);
		expect(avatars.handlePart("s1", id, big.subarray(half))).to.equal(true);
		expect(avatars.handlePart("s1", id, big)).to.equal(false);
		avatars.handleResult("s1", {id, status: 200, contentType: "image/png"});

		const file = avatars.getEntry("SP", "Juniper")!.file!;
		expect(fs.readFileSync(path.join(dir, file)).equals(big)).to.equal(true);
	});

	it("waits for a browser's lookup when asked to, if there is a browser for it", async function () {
		avatars.want("SP", "Juniper", 1);
		await avatars.settled("SP", "Juniper", true);
		expect(avatars.isLookingUp("SP", "Juniper")).to.equal(true);

		register();
		let done = false;
		const wait = avatars.settled("SP", "Juniper", true).then(() => (done = true));
		tick();
		await Promise.resolve();
		expect(done).to.equal(false);
		avatars.handleResult("s1", {id: jobs[0].job.id, status: 200, data: png});
		await wait;
		expect(avatars.isLookingUp("SP", "Juniper")).to.equal(false);
	});

	it("pauses the tracker when the browser isn't logged in, and keeps the job", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s1", {
			id: jobs[0].job.id,
			status: 200,
			contentType: "text/html",
			finalUrl: "https://seedpool.org/login",
		});

		expect(avatars.getEntry("SP", "Juniper")).to.equal(undefined);
		expect(avatars.getQueue().map((j) => j.nick)).to.deep.equal(["Juniper"]);

		tick(29 * 60 * 1000);
		expect(jobs).to.have.length(1);
		tick(2 * 60 * 1000);
		expect(jobs).to.have.length(2);
	});

	it("backs off when the tracker is busy", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s1", {id: jobs[0].job.id, status: 429});
		tick(30_000);
		expect(jobs).to.have.length(1);
		tick(31_000);
		expect(jobs).to.have.length(2);
	});

	it("gives a fetcher's jobs back when it disconnects", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.unregisterFetcher("s1");
		expect(avatars.getQueue().map((j) => j.nick)).to.deep.equal(["Juniper"]);
	});

	it("keeps the cache across restarts", function () {
		avatars.want("SP", "Juniper", 1);
		register();
		tick();
		avatars.handleResult("s1", {id: jobs[0].job.id, status: 200, data: png});
		const file = avatars.getEntry("SP", "Juniper")!.file;
		avatars.stop();

		avatars.init({dir, deps, now: () => now, tick: false, users: () => [user]});
		expect(avatars.getEntry("SP", "Juniper")?.file).to.equal(file);
	});

	describe("public addresses", function () {
		const settle = () => new Promise((resolve) => setImmediate(resolve));
		const lastModified = "Wed, 28 Jan 2026 22:07:56 GMT";
		const file = "https://cdn.example/Juniper.JPG";

		beforeEach(function () {
			trackers.SP.avatarUrl = "https://cdn.example/{nick}.{ext}";
			trackers.SP.direct = true;
		});

		it("are fetched by the server, without a browser, at their own rate", async function () {
			directAnswer = {status: 200, data: png, finalUrl: file, lastModified};
			avatars.want("SP", "Juniper", 0);
			avatars.want("SP", "Hori", 0);
			register();
			tick();
			tick(1000);
			expect(directJobs).to.have.length(1); // one at a time
			await settle();

			expect(jobs).to.have.length(0);
			expect(directJobs[0]).to.include({
				url: "https://cdn.example/{nick}.{ext}",
				nick: "Juniper",
			});
			expect(avatars.getEntry("SP", "juniper")).to.include({status: "ok", url: file});
			expect(updates).to.have.length(1);

			tick();
			await settle();
			expect(directJobs).to.have.length(2);
		});

		it("remember the file for the next check", async function () {
			directAnswer = {status: 200, data: png, finalUrl: file, lastModified};
			avatars.want("SP", "Juniper", 0);
			tick();
			await settle();

			directAnswer = {status: 304};
			now += 31 * 24 * 3600 * 1000;
			avatars.want("SP", "Juniper", 0);
			tick();
			await settle();
			expect(directJobs[1].known).to.deep.equal({url: file, lastModified});
			expect(avatars.getEntry("SP", "Juniper")).to.include({url: file, fetchedAt: now});
		});

		it("are fetched again when someone asks, though the cache is fresh", async function () {
			directAnswer = {status: 200, contentType: "image/png", data: png};
			avatars.want("SP", "Juniper", 1);
			tick();
			await Promise.resolve();
			await Promise.resolve();
			expect(avatars.getEntry("SP", "Juniper")?.status).toBe("ok");

			// Pressed again at once: that's still the newest
			avatars.want("SP", "Juniper", 1, true);
			expect(avatars.getQueue()).toHaveLength(0);

			now += avatarLimits.refreshAgainMs;
			avatars.want("SP", "Juniper", 1);
			expect(avatars.getQueue()).toHaveLength(0);
			avatars.want("SP", "Juniper", 1, true);
			expect(avatars.getQueue()).toHaveLength(1);
		});

		it("back off when blocked, and keep the job", async function () {
			directAnswer = {status: 0};
			avatars.want("SP", "Juniper", 0);
			tick();
			await settle();
			expect(avatars.getEntry("SP", "Juniper")).to.equal(undefined);
			tick(59_000);
			expect(directJobs).to.have.length(1);
			tick(1000);
			expect(directJobs).to.have.length(2);
		});

		it("say when a lookup is done, whatever came of it", async function () {
			let done = "";
			const wait = (nick: string) =>
				avatars.settled("SP", nick).then(() => {
					done = nick;
				});

			directAnswer = {status: 200, data: png, finalUrl: file, lastModified};
			avatars.want("SP", "Juniper", 1);
			void wait("juniper");
			await settle();
			expect(done).to.equal("");
			tick();
			await settle();
			expect(done).to.equal("juniper");
			expect(updates).to.have.length(1);

			directAnswer = {status: 404};
			avatars.want("SP", "Hori", 1);
			void wait("Hori");
			tick(1000);
			await settle();
			expect(done).to.equal("Hori");

			// Nothing to wait for: already known
			avatars.want("SP", "Juniper", 1);
			await wait("Juniper");
			expect(done).to.equal("Juniper");
		});

		it("never take a nick with a slash", function () {
			avatars.want("SP", "a/b", 1);
			expect(avatars.getQueue()).to.have.length(0);
		});
	});

	it("does nothing when turned off", function () {
		settings.enable = false;
		avatars.noteSpeaker(net("irc.seedpool.org"), "Juniper", {channel: "#seedpool"});
		expect(avatars.getQueue()).to.have.length(0);
		expect(avatars.listFor(user)).to.deep.equal([]);
	});
});
