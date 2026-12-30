import {describe, expect, it} from "vitest";
import {buildUserscript, fetchRules} from "../src/userscript.js";

const seedpool = "https://seedpool.org/authenticated-images/user-avatars/{nick}";

describe("userscript", function () {
	it("runs only on the Lounge's address and fetches only its trackers' avatars", function () {
		const script = buildUserscript({
			origin: "https://irc.example.org/lounge/",
			avatarUrls: [seedpool],
			version: "0.1.0",
			scriptUrl:
				"https://irc.example.org/lounge/packages/thelounge-tracker-avatars/x/userscript.user.js",
		})!;

		expect(script).to.contain("// @match        https://irc.example.org/lounge/*");
		expect(script).to.contain("// @connect      seedpool.org");
		expect(script).not.to.contain("*://*/*");
		expect(script).to.match(/@version {6}0\.1\.0\.\d+/);
		expect(script).to.contain(
			"// @updateURL    https://irc.example.org/lounge/packages/thelounge-tracker-avatars/x/userscript.user.js"
		);
		expect(script).to.contain(
			'const ALLOWED_PREFIXES = ["https://seedpool.org/authenticated-images/user-avatars/"]'
		);
	});

	it("takes host and prefix from each avatar address, https only", function () {
		expect(
			fetchRules([
				seedpool,
				"http://plain.example/{nick}",
				"https://other.example/a/{nick}.png",
			])
		).to.deep.equal({
			hosts: ["other.example", "seedpool.org"],
			prefixes: [
				"https://other.example/a/",
				"https://seedpool.org/authenticated-images/user-avatars/",
			],
		});
	});

	it("refuses odd addresses and no trackers", function () {
		expect(
			buildUserscript({origin: "javascript:alert(1)", avatarUrls: [seedpool], version: "1"})
		).to.equal(null);
		expect(
			buildUserscript({
				origin: "https://x.example\n// @match *://*/*",
				avatarUrls: [seedpool],
				version: "1",
			})
		).to.equal(null);
		expect(
			buildUserscript({origin: "https://x.example", avatarUrls: [], version: "1"})
		).to.equal(null);
	});
});
