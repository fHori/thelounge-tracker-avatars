import {toAvatarSource, type AvatarSource} from "./trackers.js";

/**
 * Avatar addresses of trackers, by The Lounge tracker id (see its `trackers`
 * config). Only trackers confirmed to work are listed. UNIT3D versions differ:
 * newer ones keep avatars at /authenticated-images/user-avatars/<nick>, older
 * ones at /files/img/<nick>.png. Seedpool also has them on its public CDN, under
 * the uploaded file's extension.
 */
export const presetAvatarUrls: Record<string, string | AvatarSource> = {
	SP: {url: "https://cdn.seedpool.org/{nick}.{ext}", direct: true},
	ATH: "https://aither.cc/authenticated-images/user-avatars/{nick}",
	IHD: "https://infinityhd.net/authenticated-images/user-avatars/{nick}",
	ULCX: "https://upload.cx/authenticated-images/user-avatars/{nick}",
	MNS: "https://midnightscene.cc/authenticated-images/user-avatars/{nick}",
	ZNTH: "https://znth.cx/authenticated-images/user-avatars/{nick}",
	"OE+": "https://onlyencodes.cc/files/img/{nick}.png",
};

/**
 * The presets with the admin's `avatarUrls` setting over them: an address adds
 * or replaces a tracker's, `false` or `""` turns it off. Unusable addresses are
 * skipped (https with {nick} only; {ext} only with `direct`).
 */
export function avatarUrlsFrom(setting: unknown): Record<string, AvatarSource> {
	const result: Record<string, AvatarSource> = {};

	for (const [id, value] of Object.entries(presetAvatarUrls)) {
		result[id] = typeof value === "string" ? {url: value} : value;
	}

	if (setting && typeof setting === "object" && !Array.isArray(setting)) {
		for (const [id, value] of Object.entries(setting)) {
			const source = toAvatarSource(value);

			if (value === false || value === "" || value === null) {
				delete result[id];
			} else if (source) {
				result[id] = source;
			}
		}
	}

	return result;
}
