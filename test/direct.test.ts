import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

import {avatarExtensions, directCandidates, directLimits, fetchDirect} from "../src/direct.js";

const url = "https://cdn.example/{nick}.{ext}";
const nick = "Juniper";
const file = (ext: string) => `https://cdn.example/Juniper.${ext}`;

describe("direct fetches", function () {
	let files: Record<string, () => Response>;
	let calls: {ext: string; headers: Record<string, string>}[];

	beforeEach(function () {
		files = {};
		calls = [];
		vi.stubGlobal("fetch", (address: string, init: {headers: Record<string, string>}) => {
			const ext = address.slice(address.lastIndexOf(".") + 1);
			calls.push({ext, headers: init.headers});
			return Promise.resolve(files[ext]?.() ?? new Response("", {status: 404}));
		});
	});

	afterEach(function () {
		vi.unstubAllGlobals();
	});

	const image = (body: string | Uint8Array<ArrayBuffer> = "image") =>
		new Response(body, {
			headers: {
				"content-type": "image/jpeg",
				"last-modified": "Wed, 28 Jan 2026 22:07:56 GMT",
			},
		});

	it("tries the extensions until one is there, and says which", async function () {
		files.jpg = () => image();
		const result = await fetchDirect({id: "1", url, nick});

		expect(calls.map((c) => c.ext)).to.deep.equal(["png", "jpg"]);
		expect(result).to.include({id: "1", status: 200, finalUrl: file("jpg")});
		expect(result.data).to.deep.equal(Buffer.from("image"));
	});

	it("starts with the known file, and asks only that file whether it changed", async function () {
		files.PNG = () => image();
		const lastModified = "Wed, 28 Jan 2026 22:07:56 GMT";
		const result = await fetchDirect({
			id: "1",
			url,
			nick,
			known: {url: file("gif"), lastModified},
		});

		expect(result.finalUrl).to.equal(file("PNG"));
		expect(calls.map((c) => c.ext)).to.deep.equal(["gif", "png", "jpg", "jpeg", "PNG"]);
		expect(calls.filter((c) => c.headers["If-Modified-Since"])).to.have.length(1);
		expect(calls[0].headers["If-Modified-Since"]).to.equal(lastModified);

		files.PNG = () => new Response(null, {status: 304});
		const known = {url: file("PNG"), lastModified};
		expect(await fetchDirect({id: "2", url, nick, known})).to.deep.equal({
			id: "2",
			status: 304,
		});
	});

	it("says there's no avatar only when every extension is missing", async function () {
		expect(await fetchDirect({id: "1", url, nick})).to.deep.equal({id: "1", status: 404});
		expect(calls).to.have.length(avatarExtensions.length);
	});

	it("stops at a block, redirect, challenge page or network error, without a verdict", async function () {
		const answers = [
			() => new Response("", {status: 403}),
			() => new Response("", {status: 302, headers: {location: "https://elsewhere.example"}}),
			() => new Response("<html>", {headers: {"content-type": "text/html"}}),
			() => {
				throw new Error("offline");
			},
		];

		for (const answer of answers) {
			calls = [];
			files.png = answer;
			expect(await fetchDirect({id: "1", url, nick})).to.deep.equal({id: "1", status: 0});
			expect(calls).to.have.length(1);
		}
	});

	it("tries a lower case nick capitalised as well, after the nick itself", function () {
		const candidates = directCandidates({id: "1", url, nick: "rowan"});
		expect(candidates).to.deep.equal([
			...avatarExtensions.map((ext) => `https://cdn.example/rowan.${ext}`),
			...avatarExtensions.map((ext) => `https://cdn.example/Rowan.${ext}`),
		]);
	});

	it("keeps the known file's case, but not a file of another source", function () {
		const known = {url: "https://cdn.example/SampleUser.jpg"};
		const job = {id: "1", url, nick: "sampleuser"};
		expect(directCandidates({...job, known})[0]).to.equal(known.url);

		const other = {url: "https://old.example/SampleUser.jpg"};
		expect(directCandidates({...job, known: other})).not.to.include(other.url);
	});

	it("drops images over the limit", async function () {
		files.png = () => image(new Uint8Array(directLimits.maxBytes + 1));
		const result = await fetchDirect({id: "1", url, nick});
		expect(result.status).to.equal(200);
		expect(result.data).to.equal(undefined);
	});
});
