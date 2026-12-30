// Same rules as The Lounge's shared/trackers.ts
export const trackerNickPlaceholder = "{nick}";

// Only in addresses the server fetches itself (see direct.ts)
export const avatarExtPlaceholder = "{ext}";

/**
 * Where a tracker's avatars are. Normally behind its login, so a logged-in
 * browser fetches them; `direct` ones are public and the server does.
 */
export type AvatarSource = {url: string; direct?: boolean};

/** An https address with a place for the nick. */
export function isUsableAvatarUrl(url: unknown): url is string {
	if (typeof url !== "string" || !url.includes(trackerNickPlaceholder)) {
		return false;
	}

	try {
		return new URL(url.replace(trackerNickPlaceholder, "nick")).protocol === "https:";
	} catch {
		return false;
	}
}

/** A source from an address (through a browser) or `{url, direct}`; null if unusable. */
export function toAvatarSource(value: unknown): AvatarSource | null {
	const {url, direct} =
		value && typeof value === "object"
			? (value as {url?: unknown; direct?: unknown})
			: {url: value, direct: false};

	if (!isUsableAvatarUrl(url) || (direct !== true && url.includes(avatarExtPlaceholder))) {
		return null;
	}

	return direct === true ? {url, direct} : {url};
}
