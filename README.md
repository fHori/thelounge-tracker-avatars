# Tracker avatars for The Lounge

Profile pictures for IRC users who are also users of a private tracker, shown before names in messages and the user list, or wherever the theme draws them. Seedpool, MidnightScene, Zenith, OnlyEncodes, Aither, InfinityHD and Upload.cx work out of the box; other trackers work once you add their avatar address.

Seedpool's avatars are public, so the server fetches them itself and there's nothing to set up. The other trackers need a login: a browser that's logged in to the tracker fetches those through a small userscript, slowly on purpose (5 a minute by default). Either way the server caches the images on disk for every device and every user, and lookups are only for people who speak or whose nick you open, never whole user lists.

It needs [Horizon Lounge](https://github.com/fHori/thelounge) with the theme API (version 1).

## Install

```bash
thelounge install github:fHori/thelounge-tracker-avatars
```

The package runs server code, so The Lounge asks whether to allow it. Answer `y`, or later:

```bash
thelounge packages allow thelounge-tracker-avatars
```

Then restart The Lounge.

## Trackers

Which IRC networks belong to which tracker comes from The Lounge's `trackers` config. The avatar addresses are this package's: an https address with `{nick}` where the nick goes, by tracker id. Only trackers confirmed to work are built in:

| Tracker               | Avatar address                                                      |
| --------------------- | ------------------------------------------------------------------- |
| Seedpool (`SP`)       | `https://cdn.seedpool.org/{nick}.{ext}` (public)                    |
| Aither (`ATH`)        | `https://aither.cc/authenticated-images/user-avatars/{nick}`        |
| InfinityHD (`IHD`)    | `https://infinityhd.net/authenticated-images/user-avatars/{nick}`   |
| Upload.cx (`ULCX`)    | `https://upload.cx/authenticated-images/user-avatars/{nick}`        |
| MidnightScene (`MNS`) | `https://midnightscene.cc/authenticated-images/user-avatars/{nick}` |
| Zenith (`ZNTH`)       | `https://znth.cx/authenticated-images/user-avatars/{nick}`          |
| OnlyEncodes (`OE+`)   | `https://onlyencodes.cc/files/img/{nick}.png`                       |

UNIT3D versions differ: newer ones use `/authenticated-images/user-avatars/{nick}`, older ones `/files/img/{nick}.png`. Add or change one with the `avatarUrls` setting below.

For a public address, use `{url, direct: true}`: the server fetches it, without the userscript. `{ext}` in it tries `png`, `jpg`, `jpeg` and `gif` (and `PNG`, `JPG`), first with the nick as written and then capitalised, and remembers the file that worked.

## Settings

In The Lounge's `config.js`:

```js
packageConfig: {
	"thelounge-tracker-avatars": {
		enable: true, // false to stop looking up and serving avatars
		ratePerMinute: 5, // most lookups per minute per tracker, for the whole server
		directPerMinute: 60, // the same for public addresses
		refreshDays: 30, // a cached avatar is checked again at most this often
		notFoundDays: 7, // how long "no avatar" is remembered
		publicUrl: "https://irc.example.org", // your Lounge's address, for the userscript (optional)
		// avatar addresses by tracker id, over the built-in ones; false turns one off
		avatarUrls: {
			XYZ: "https://xyz.example/authenticated-images/user-avatars/{nick}",
			ABC: {url: "https://cdn.abc.example/{nick}.{ext}", direct: true},
		},
	},
},
```

Images are kept in `packages/thelounge-tracker-avatars/cache` in The Lounge's home.

## The userscript

Only for trackers whose avatars need a login.

Your Lounge makes the userscript for you: it only runs on your Lounge's address and may only fetch the avatar addresses of your trackers.

1. Install a userscript manager (Tampermonkey or Violentmonkey). In recent Chrome, turn on "Allow user scripts" in the extension's details.
2. In the Lounge, open **Settings → Trackers** and press **Install** under Profile pictures (or open `https://<your-lounge>/packages/thelounge-tracker-avatars/x/userscript.user.js`).
3. Stay logged in to the tracker in the same browser. Avatars fill in as people talk; clicking a nick looks it up first.

If pressing **Install** only shows the script's text, your Lounge is probably behind a proxy with its own login, which the userscript manager doesn't have. Press **Copy** instead and paste it into a new script in the manager. It can't update itself then.

**Settings → Trackers** says **Update available** when the script in your browser isn't the one your Lounge makes now, for example after your trackers change. The script never fetches more than one image every 10 seconds, and the server pauses its queue when you're not logged in to the tracker. Phones and browsers without the script still show the cached avatars.

If The Lounge is behind a reverse proxy and the script's `@match` shows the wrong address, set `publicUrl`.

## Development

`src/` is TypeScript; `server.js` is built from it and committed, so installing needs no build.

```bash
npm install
npm run build
npm run typecheck && npm run lint && npm test
```

## License

MIT
