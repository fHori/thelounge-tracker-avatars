import type {AvatarResult} from "./avatars.js";
import {avatarExtPlaceholder, trackerNickPlaceholder} from "./trackers.js";

/**
 * Avatars at public addresses (no login), fetched by the server itself.
 *
 * A site that names the file after the upload (`Juniper.jpg`, `Hori.png`) has
 * `{ext}` in its address: the extensions are tried in turn, for the nick as it's
 * written and then capitalised (file names are case-sensitive, nicks aren't).
 * The file that was there last time goes first.
 */

// What people upload, most likely first. Upper case ones are real: UNIT3D keeps
// the extension as uploaded, and file names are case-sensitive.
export const avatarExtensions = ["png", "jpg", "jpeg", "gif", "PNG", "JPG"];

export const directLimits = {
	maxBytes: 2 * 1024 * 1024,
	timeoutMs: 30 * 1000, // for all addresses together
};

export type DirectJob = {
	id: string;
	url: string; // the source's address, with its placeholders
	nick: string;
	known?: {url: string; lastModified?: string}; // the file we have
};
export type DirectFetch = (job: DirectJob) => Promise<AvatarResult>;

/** The addresses to try for someone, in order. */
export function directCandidates({url, nick, known}: DirectJob): string[] {
	const nicks = [nick, nick.charAt(0).toUpperCase() + nick.slice(1)];
	const extensions = url.includes(avatarExtPlaceholder) ? avatarExtensions : [""];
	const candidates = nicks.flatMap((name) =>
		extensions.map((ext) =>
			url
				.replace(avatarExtPlaceholder, ext)
				.replace(trackerNickPlaceholder, () => encodeURIComponent(name))
		)
	);

	// Only while it's still this source's, in whatever case the nick was then
	const last = known?.url.toLowerCase();
	const first = known && candidates.some((c) => c.toLowerCase() === last) ? [known.url] : [];

	return [...new Set([...first, ...candidates])];
}

export const fetchDirect: DirectFetch = async (job) => {
	const signal = AbortSignal.timeout(directLimits.timeoutMs);

	try {
		for (const url of directCandidates(job)) {
			const headers: Record<string, string> = {Accept: "image/*"};

			// Only for the file we have, not for another one
			if (job.known?.lastModified && url === job.known.url) {
				headers["If-Modified-Since"] = job.known.lastModified;
			}

			const res = await fetch(url, {headers, signal, redirect: "manual"});

			if (res.status === 404 || res.status === 410) {
				await res.body?.cancel();
				continue;
			}

			const contentType = res.headers.get("content-type") || "";

			if (res.status === 200 && !contentType.startsWith("text/html")) {
				return {
					id: job.id,
					status: 200,
					contentType,
					lastModified: res.headers.get("last-modified") || undefined,
					data: await readLimited(res),
					finalUrl: url,
				};
			}

			await res.body?.cancel();

			// Anything else (blocked, busy, redirected, a challenge page) says nothing
			// about this person: 0 makes the cache back off and try again later
			return {id: job.id, status: res.status === 304 ? 304 : 0};
		}
	} catch {
		return {id: job.id, status: 0};
	}

	return {id: job.id, status: 404};
};

/** The body, or nothing when it's over the limit. */
async function readLimited(res: Response): Promise<Buffer | undefined> {
	const chunks: Uint8Array[] = [];
	let size = 0;

	// Leaving the loop early cancels the download
	for await (const chunk of res.body || []) {
		size += chunk.length;

		if (size > directLimits.maxBytes) {
			return undefined;
		}

		chunks.push(chunk);
	}

	return Buffer.concat(chunks);
}
