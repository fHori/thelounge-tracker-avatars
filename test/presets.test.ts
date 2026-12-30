import {describe, expect, it} from "vitest";
import {avatarUrlsFrom, presetAvatarUrls} from "../src/presets.js";

describe("avatar addresses", function () {
	it("ships the confirmed trackers", function () {
		expect(Object.keys(presetAvatarUrls).sort()).to.deep.equal([
			"ATH",
			"IHD",
			"MNS",
			"OE+",
			"SP",
			"ULCX",
			"ZNTH",
		]);
		expect(avatarUrlsFrom(undefined)).to.have.all.keys(Object.keys(presetAvatarUrls));
		expect(avatarUrlsFrom(undefined).SP).to.deep.equal({
			url: "https://cdn.seedpool.org/{nick}.{ext}",
			direct: true,
		});
	});

	it("takes the admin's additions, replacements and removals", function () {
		const urls = avatarUrlsFrom({
			XYZ: "https://xyz.example/files/img/{nick}.png",
			SP: "https://seedpool.org/other/{nick}",
			MNS: false,
			BAD: "http://plain.example/{nick}",
			NONICK: "https://x.example/avatar.png",
			CDN: {url: "https://cdn.example/{nick}.{ext}", direct: true},
			EXT: "https://x.example/{nick}.{ext}", // only the server tries extensions
		});

		expect(urls.XYZ).to.deep.equal({url: "https://xyz.example/files/img/{nick}.png"});
		expect(urls.SP).to.deep.equal({url: "https://seedpool.org/other/{nick}"});
		expect(urls).not.to.have.property("MNS");
		expect(urls).not.to.have.property("BAD");
		expect(urls).not.to.have.property("NONICK");
		expect(urls.CDN).to.deep.equal({url: "https://cdn.example/{nick}.{ext}", direct: true});
		expect(urls).not.to.have.property("EXT");
	});
});
