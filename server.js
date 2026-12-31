// src/server.ts
import fs2 from "fs";
import path2 from "path";
import { fileURLToPath } from "url";

// src/avatars.ts
import crypto from "crypto";
import fs from "fs";
import path from "path";

// src/trackers.ts
var trackerNickPlaceholder = "{nick}";
var avatarExtPlaceholder = "{ext}";
function isUsableAvatarUrl(url) {
  if (typeof url !== "string" || !url.includes(trackerNickPlaceholder)) {
    return false;
  }
  try {
    return new URL(url.replace(trackerNickPlaceholder, "nick")).protocol === "https:";
  } catch {
    return false;
  }
}
function toAvatarSource(value) {
  const { url, direct } = value && typeof value === "object" ? value : { url: value, direct: false };
  if (!isUsableAvatarUrl(url) || direct !== true && url.includes(avatarExtPlaceholder)) {
    return null;
  }
  return direct === true ? { url, direct } : { url };
}

// src/direct.ts
var avatarExtensions = ["png", "jpg", "jpeg", "gif", "PNG", "JPG"];
var directLimits = {
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 30 * 1e3
  // for all addresses together
};
function directCandidates({ url, nick, known }) {
  const nicks = [nick, nick.charAt(0).toUpperCase() + nick.slice(1)];
  const extensions = url.includes(avatarExtPlaceholder) ? avatarExtensions : [""];
  const candidates = nicks.flatMap(
    (name) => extensions.map(
      (ext) => url.replace(avatarExtPlaceholder, ext).replace(trackerNickPlaceholder, () => encodeURIComponent(name))
    )
  );
  const last = known?.url.toLowerCase();
  const first = known && candidates.some((c) => c.toLowerCase() === last) ? [known.url] : [];
  return [.../* @__PURE__ */ new Set([...first, ...candidates])];
}
var fetchDirect = async (job) => {
  const signal = AbortSignal.timeout(directLimits.timeoutMs);
  try {
    for (const url of directCandidates(job)) {
      const headers = { Accept: "image/*" };
      if (job.known?.lastModified && url === job.known.url) {
        headers["If-Modified-Since"] = job.known.lastModified;
      }
      const res = await fetch(url, { headers, signal, redirect: "manual" });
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
          lastModified: res.headers.get("last-modified") || void 0,
          data: await readLimited(res),
          finalUrl: url
        };
      }
      await res.body?.cancel();
      return { id: job.id, status: res.status === 304 ? 304 : 0 };
    }
  } catch {
    return { id: job.id, status: 0 };
  }
  return { id: job.id, status: 404 };
};
async function readLimited(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body || []) {
    size += chunk.length;
    if (size > directLimits.maxBytes) {
      return void 0;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// src/avatars.ts
var imagePath = "packages/thelounge-tracker-avatars/x/img/";
var avatarLimits = {
  maxBytes: 3 * 1024 * 1024,
  // sent in parts: a message to The Lounge is at most ~1 MB
  maxQueue: 200,
  maxLowPriorityQueue: 100,
  lowPriorityMaxAgeMs: 60 * 60 * 1e3,
  jobTimeoutMs: 60 * 1e3,
  settleTimeoutMs: 9 * 1e3,
  // The Lounge's Refresh waits ten
  refreshAgainMs: 10 * 1e3,
  loginPauseMs: 30 * 60 * 1e3,
  maxBackoffMs: 15 * 60 * 1e3,
  maxNickLength: 64,
  maxHosts: 16
};
var imageTypes = [
  { ext: "png", type: "image/png", test: (b) => b.length > 8 && b.readUInt32BE(0) === 2303741511 },
  {
    ext: "jpg",
    type: "image/jpeg",
    test: (b) => b.length > 3 && b[0] === 255 && b[1] === 216 && b[2] === 255
  },
  {
    ext: "gif",
    type: "image/gif",
    test: (b) => b.length > 6 && b.toString("ascii", 0, 4) === "GIF8"
  },
  {
    ext: "webp",
    type: "image/webp",
    test: (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP"
  }
];
var avatarContentTypes = Object.fromEntries(
  imageTypes.map((t) => [t.ext, t.type])
);
var avatarFileRegex = /^[a-f0-9]{32}\.(png|jpg|gif|webp)$/;
var nickRegex = /^[^\s,*?!@:]+$/;
var Avatars = class {
  dir = "";
  secret = "";
  entries = /* @__PURE__ */ new Map();
  queue = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  fetchers = /* @__PURE__ */ new Map();
  lastAssignAt = /* @__PURE__ */ new Map();
  pausedUntil = /* @__PURE__ */ new Map();
  backoffMs = /* @__PURE__ */ new Map();
  waiting = /* @__PURE__ */ new Map();
  saveTimer = null;
  tickTimer = null;
  users = () => [];
  now = Date.now;
  deps = {
    settings: () => ({}),
    source: () => null,
    fetchDirect: (job) => Promise.resolve({ id: job.id, status: 0 }),
    trackersForNetwork: () => [],
    log: { info() {
    }, warn() {
    } }
  };
  /** Loads the cache and starts handing out jobs. */
  init(options) {
    this.users = options.users;
    this.deps = options.deps;
    this.now = options.now || Date.now;
    this.dir = options.dir;
    this.entries.clear();
    this.queue.clear();
    this.lastAssignAt.clear();
    this.pausedUntil.clear();
    this.backoffMs.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
    }
    this.pending.clear();
    fs.mkdirSync(this.dir, { recursive: true, mode: 448 });
    this.secret = this.loadSecret();
    this.loadIndex();
    if (options.tick !== false && !this.tickTimer) {
      this.tickTimer = setInterval(() => this.tick(), 1e3);
      this.tickTimer.unref();
    }
  }
  stop() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
    }
    this.pending.clear();
    this.flush();
  }
  get enabled() {
    return this.deps.settings().enable !== false && this.dir !== "";
  }
  getDir() {
    return this.dir;
  }
  /** The avatar address for a tracker and nick; may still have {ext} in it. */
  avatarUrlFor(tracker, nick) {
    const source = this.deps.source(tracker);
    if (!source || source.direct && nick.includes("/")) {
      return null;
    }
    return source.url.replace(trackerNickPlaceholder, () => encodeURIComponent(nick));
  }
  /**
   * Trackers with avatars whose users chat on this network. With a scope,
   * only those that apply there: in a channel, trackers without a channel
   * list or that list it; in a private message, only trackers without a
   * channel list (the same rule as tracker profile links).
   */
  trackersFor(network, scope) {
    const trackers = this.deps.trackersForNetwork(network);
    const chan = scope?.channel?.toLowerCase();
    return trackers.filter((t) => t.avatars).filter((t) => {
      if (!t.channels || !scope) {
        return true;
      }
      return !scope.query && !!chan && t.channels.some((c) => c.toLowerCase() === chan);
    }).map((t) => t.id);
  }
  /** Someone spoke: look them up if we don't know their avatar yet. */
  noteSpeaker(network, nick, scope) {
    if (!this.enabled) {
      return;
    }
    for (const tracker of this.trackersFor(network, scope)) {
      this.want(tracker, nick, 0);
    }
  }
  /**
   * Queue a lookup unless the cache is still fresh. Priority 1 = someone opened
   * this nick. With `refresh` (someone asked for it) only one of the last few
   * seconds counts as fresh.
   */
  want(tracker, nick, priority, refresh = false) {
    if (!this.enabled || typeof nick !== "string" || !this.avatarUrlFor(tracker, nick)) {
      return;
    }
    if (nick.length === 0 || nick.length > avatarLimits.maxNickLength || !nickRegex.test(nick)) {
      return;
    }
    const key = `${tracker}:${nick.toLowerCase()}`;
    const now = this.now();
    const entry = this.entries.get(key);
    if (entry) {
      entry.seenAt = now;
      if (refresh ? now - entry.fetchedAt < avatarLimits.refreshAgainMs : this.isFresh(entry, now)) {
        return;
      }
    }
    if ([...this.pending.values()].some((p) => p.job.key === key)) {
      return;
    }
    const existing = this.queue.get(key);
    if (existing) {
      existing.priority = Math.max(existing.priority, priority);
      return;
    }
    const low = [...this.queue.values()].filter((j) => j.priority === 0).length;
    if (this.queue.size >= avatarLimits.maxQueue || priority === 0 && low >= avatarLimits.maxLowPriorityQueue) {
      return;
    }
    this.queue.set(key, { key, tracker, nick, priority, queuedAt: now });
  }
  /** Whether a lookup is waiting for its turn or an answer. */
  isLookingUp(tracker, nick) {
    const key = `${tracker}:${nick.toLowerCase()}`;
    return this.queue.has(key) || [...this.pending.values()].some((p) => p.job.key === key);
  }
  /**
   * Resolves once the lookup of a public avatar has an answer, right away when
   * none runs. Ones a browser fetches can take minutes, so they're only waited
   * for with `browser`, and when there is one to fetch them.
   */
  settled(tracker, nick, browser = false) {
    const key = `${tracker}:${nick.toLowerCase()}`;
    if (!this.isLookingUp(tracker, nick) || !(this.deps.source(tracker)?.direct || browser && this.hasFetcher(tracker, nick)) || this.now() < (this.pausedUntil.get(tracker) || 0)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const waiting = this.waiting.get(key) ?? /* @__PURE__ */ new Set();
      this.waiting.set(key, waiting);
      let timer = void 0;
      const done = () => {
        clearTimeout(timer);
        waiting.delete(done);
        if (waiting.size === 0 && this.waiting.get(key) === waiting) {
          this.waiting.delete(key);
        }
        resolve();
      };
      timer = setTimeout(done, avatarLimits.settleTimeoutMs);
      timer.unref();
      waiting.add(done);
    });
  }
  isFresh(entry, now) {
    const avatars = this.deps.settings();
    const days = entry.status === "ok" ? avatars.refreshDays ?? 30 : avatars.notFoundDays ?? 7;
    return now - entry.fetchedAt < Math.max(0, Number(days) || 0) * 24 * 3600 * 1e3;
  }
  /** A browser that can fetch from these hosts (logged in there) offers to help. */
  registerFetcher(socketId, userName, hosts, emit) {
    if (!Array.isArray(hosts)) {
      return;
    }
    const clean = hosts.filter((h) => typeof h === "string" && /^[a-z0-9.-]{1,253}$/i.test(h)).slice(0, avatarLimits.maxHosts).map((h) => h.toLowerCase());
    if (clean.length === 0) {
      this.unregisterFetcher(socketId);
      return;
    }
    const existing = this.fetchers.get(socketId);
    if (!existing) {
      this.deps.log.info(
        `Avatars: a browser of ${userName} can fetch avatars from ${clean.join(", ")}`
      );
    }
    this.fetchers.set(socketId, {
      socketId,
      userName,
      hosts: new Set(clean),
      busy: existing?.busy || false,
      emit
    });
  }
  unregisterFetcher(socketId) {
    this.fetchers.delete(socketId);
    for (const [id, p] of this.pending) {
      if (p.socketId === socketId) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        this.requeue(p.job);
      }
    }
  }
  /** Hands out at most one job per tracker per rate interval. Called every second. */
  tick() {
    if (!this.enabled || this.queue.size === 0) {
      return;
    }
    const now = this.now();
    const settings = this.deps.settings();
    const interval = 6e4 / Math.max(1, Number(settings.ratePerMinute) || 5);
    const directInterval = 6e4 / Math.max(1, Number(settings.directPerMinute) || 60);
    for (const [key, job] of this.queue) {
      if (job.priority === 0 && now - job.queuedAt > avatarLimits.lowPriorityMaxAgeMs) {
        this.queue.delete(key);
      }
    }
    const trackers = new Set([...this.queue.values()].map((j) => j.tracker));
    for (const tracker of trackers) {
      if (now < (this.pausedUntil.get(tracker) || 0)) {
        continue;
      }
      const source = this.deps.source(tracker);
      const direct = source?.direct === true;
      if (now - (this.lastAssignAt.get(tracker) ?? -Infinity) < (direct ? directInterval : interval)) {
        continue;
      }
      const job = this.nextJob(tracker);
      if (!job) {
        continue;
      }
      const url = this.avatarUrlFor(tracker, job.nick);
      if (!url) {
        this.queue.delete(job.key);
        continue;
      }
      if (direct) {
        if (!this.directBusy(tracker)) {
          this.lastAssignAt.set(tracker, now);
          this.runDirect(job, source.url).catch(
            (e) => this.deps.log.warn(`Avatars: ${String(e)}`)
          );
        }
        continue;
      }
      const fetcher = this.pickFetcher(tracker, new URL(url).hostname.toLowerCase());
      if (!fetcher) {
        continue;
      }
      this.lastAssignAt.set(tracker, now);
      fetcher.busy = true;
      const id = this.start(job, fetcher.socketId);
      const entry = this.entries.get(job.key);
      fetcher.emit({
        id,
        url,
        ifModifiedSince: entry?.status === "ok" ? entry.lastModified : void 0
      });
    }
  }
  /** Moves a job from the queue to the ones being fetched. */
  start(job, socketId) {
    const id = crypto.randomBytes(12).toString("hex");
    const timer = setTimeout(() => this.timeout(id), avatarLimits.jobTimeoutMs);
    timer.unref();
    this.queue.delete(job.key);
    this.pending.set(id, { job, socketId, timer });
    return id;
  }
  // One at a time per tracker
  directBusy(tracker) {
    return [...this.pending.values()].some(
      (p) => p.socketId === null && p.job.tracker === tracker
    );
  }
  async runDirect(job, url) {
    const id = this.start(job, null);
    const entry = this.entries.get(job.key);
    const result = await this.deps.fetchDirect({
      id,
      url,
      nick: job.nick,
      known: entry?.status === "ok" && entry.url ? { url: entry.url, lastModified: entry.lastModified } : void 0
    });
    this.handleResult(null, result);
  }
  nextJob(tracker) {
    let best;
    for (const job of this.queue.values()) {
      if (job.tracker !== tracker) {
        continue;
      }
      if (!best || job.priority > best.priority || job.priority === best.priority && job.queuedAt < best.queuedAt) {
        best = job;
      }
    }
    return best;
  }
  // A fetcher that can reach the host, belongs to a user on one of the tracker's networks, and is idle
  pickFetcher(tracker, host, orBusy = false) {
    const users = this.users();
    for (const f of this.fetchers.values()) {
      if (f.busy && !orBusy || !f.hosts.has(host)) {
        continue;
      }
      const user = users.find((u) => u.name === f.userName);
      if (user && user.networks.some((n) => this.trackersFor(n).includes(tracker))) {
        return f;
      }
    }
    return void 0;
  }
  hasFetcher(tracker, nick) {
    const url = this.avatarUrlFor(tracker, nick);
    return url !== null && this.pickFetcher(tracker, new URL(url).hostname.toLowerCase(), true) !== void 0;
  }
  timeout(id) {
    const p = this.pending.get(id);
    if (!p) {
      return;
    }
    this.pending.delete(id);
    const f = p.socketId === null ? void 0 : this.fetchers.get(p.socketId);
    if (f) {
      f.busy = false;
    }
    this.requeue(p.job);
  }
  requeue(job) {
    if (!this.queue.has(job.key)) {
      this.queue.set(job.key, { ...job, queuedAt: this.now() });
    }
  }
  /** A piece of an image too big for one message; they come in order, before the result. */
  handlePart(socketId, id, data) {
    const p = typeof id === "string" ? this.pending.get(id) : void 0;
    const part = toBuffer(data);
    if (!p || p.socketId !== socketId || !part) {
      return false;
    }
    const parts = p.parts ??= [];
    const size = parts.reduce((sum, b) => sum + b.length, part.length);
    if (size > avatarLimits.maxBytes) {
      return false;
    }
    parts.push(part);
    return true;
  }
  /** What a fetcher (or the server: null) got back. Only accepted from where the job went. */
  handleResult(socketId, result) {
    if (!result || typeof result.id !== "string") {
      return;
    }
    const p = this.pending.get(result.id);
    if (!p || p.socketId !== socketId) {
      return;
    }
    clearTimeout(p.timer);
    this.pending.delete(result.id);
    try {
      this.applyResult(p, socketId, result);
    } finally {
      for (const done of [...this.waiting.get(p.job.key) ?? []]) {
        done();
      }
    }
  }
  applyResult(p, socketId, result) {
    const fetcher = socketId === null ? void 0 : this.fetchers.get(socketId);
    const maxBytes = socketId === null ? directLimits.maxBytes : avatarLimits.maxBytes;
    if (fetcher) {
      fetcher.busy = false;
    }
    const { job } = p;
    const now = this.now();
    const status = Number(result.status) || 0;
    const type = String(result.contentType || "").toLowerCase();
    const finalUrl = String(result.finalUrl || "");
    const entry = this.entries.get(job.key);
    if (status === 304 && entry?.status === "ok") {
      entry.fetchedAt = now;
      this.resetBackoff(job.tracker);
      this.scheduleSave();
      return;
    }
    if (socketId !== null && (/\/login(\/|\?|#|$)/.test(finalUrl) || status === 200 && type.startsWith("text/html"))) {
      this.pausedUntil.set(job.tracker, now + avatarLimits.loginPauseMs);
      this.requeue(job);
      this.deps.log.warn(
        `Avatars: the browser fetching ${job.tracker} avatars isn't logged in there; pausing for 30 minutes.`
      );
      return;
    }
    if (status === 200) {
      const data = p.parts ? Buffer.concat(p.parts) : toBuffer(result.data);
      const kind = data && data.length <= maxBytes ? imageTypes.find((t) => t.test(data)) : void 0;
      if (data && kind) {
        this.store(
          job,
          data,
          kind.ext,
          {
            lastModified: result.lastModified,
            url: socketId === null ? finalUrl : void 0
          },
          now
        );
        this.resetBackoff(job.tracker);
        return;
      }
      const why = !data ? `no image data (${type || "no content type"}; at most ${maxBytes / 1024} KiB)` : data.length > maxBytes ? `image too big (${Math.round(data.length / 1024)} KiB)` : `not a PNG, JPEG, GIF or WebP image (${type || "no content type"})`;
      this.markNone(job, now, why);
      return;
    }
    if (status === 429 || status >= 500 || status === 0) {
      const next = Math.min(
        Math.max((this.backoffMs.get(job.tracker) || 0) * 2, 60 * 1e3),
        avatarLimits.maxBackoffMs
      );
      this.backoffMs.set(job.tracker, next);
      if (socketId === null) {
        this.deps.log.warn(
          `Avatars: couldn't fetch from ${job.tracker}; trying again in ${next / 6e4} min.`
        );
      }
      this.pausedUntil.set(job.tracker, now + next);
      this.requeue(job);
      return;
    }
    this.markNone(job, now, `HTTP ${status}`);
  }
  resetBackoff(tracker) {
    this.backoffMs.delete(tracker);
  }
  store(job, data, ext, { lastModified, url }, now) {
    const contentHash = crypto.createHash("sha256").update(data).digest("hex");
    const file = crypto.createHash("sha256").update(`${this.secret}|${job.key}|${contentHash}`).digest("hex").slice(0, 32) + "." + ext;
    const old = this.entries.get(job.key);
    const tmp = path.join(this.dir, `${file}.tmp`);
    fs.writeFileSync(tmp, data, { mode: 384 });
    fs.renameSync(tmp, path.join(this.dir, file));
    if (old?.file && old.file !== file) {
      fs.rm(path.join(this.dir, old.file), { force: true }, () => {
      });
    }
    this.entries.set(job.key, {
      status: "ok",
      file,
      lastModified: typeof lastModified === "string" ? lastModified.slice(0, 64) : void 0,
      url,
      fetchedAt: now,
      seenAt: old?.seenAt || now
    });
    this.scheduleSave();
    this.deps.log.info(`Avatars: cached the ${job.tracker} avatar of ${job.nick}`);
    if (old?.file !== file) {
      this.broadcast(job.tracker, [
        {
          tracker: job.tracker,
          nick: job.key.slice(job.tracker.length + 1),
          url: `${imagePath}${file}`
        }
      ]);
    }
  }
  markNone(job, now, why) {
    this.deps.log.info(`Avatars: no ${job.tracker} avatar for ${job.nick}: ${why}`);
    const old = this.entries.get(job.key);
    if (old?.file) {
      fs.rm(path.join(this.dir, old.file), { force: true }, () => {
      });
      this.broadcast(job.tracker, [
        { tracker: job.tracker, nick: job.key.slice(job.tracker.length + 1), url: null }
      ]);
    }
    this.entries.set(job.key, { status: "none", fetchedAt: now, seenAt: old?.seenAt || now });
    this.scheduleSave();
  }
  broadcast(tracker, updates) {
    for (const user of this.users()) {
      if (user.networks.some((n) => this.trackersFor(n).includes(tracker))) {
        user.emit("update", updates);
      }
    }
  }
  /** Every cached avatar for the trackers on this user's networks. */
  listFor(user) {
    if (!this.enabled) {
      return [];
    }
    const trackers = new Set(user.networks.flatMap((n) => this.trackersFor(n)));
    const result = [];
    for (const [key, entry] of this.entries) {
      const sep = key.indexOf(":");
      const tracker = key.slice(0, sep);
      if (entry.status === "ok" && entry.file && trackers.has(tracker)) {
        result.push({ tracker, nick: key.slice(sep + 1), url: `${imagePath}${entry.file}` });
      }
    }
    return result;
  }
  // For tests and diagnostics
  getEntry(tracker, nick) {
    return this.entries.get(`${tracker}:${nick.toLowerCase()}`);
  }
  getQueue() {
    return [...this.queue.values()];
  }
  loadSecret() {
    const file = path.join(this.dir, "secret");
    try {
      const s2 = fs.readFileSync(file, "utf8").trim();
      if (/^[a-f0-9]{64}$/.test(s2)) {
        return s2;
      }
    } catch {
    }
    const s = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(file, s, { mode: 384 });
    return s;
  }
  loadIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dir, "index.json"), "utf8"));
      for (const [key, e] of Object.entries(raw.entries || {})) {
        if (e && (e.status === "ok" || e.status === "none") && typeof e.fetchedAt === "number") {
          if (e.status === "ok" && !(typeof e.file === "string" && avatarFileRegex.test(e.file))) {
            continue;
          }
          this.entries.set(key, e);
        }
      }
    } catch (e) {
      if (e.code !== "ENOENT") {
        this.deps.log.warn(
          `Avatars: could not read the cache index, starting empty: ${String(e)}`
        );
      }
    }
  }
  scheduleSave() {
    if (this.saveTimer) {
      return;
    }
    this.saveTimer = setTimeout(() => this.flush(), 2e3);
    this.saveTimer.unref();
  }
  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dir) {
      return;
    }
    const tmp = path.join(this.dir, "index.json.tmp");
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, entries: Object.fromEntries(this.entries) }),
      { mode: 384 }
    );
    fs.renameSync(tmp, path.join(this.dir, "index.json"));
  }
};
function toBuffer(data) {
  if (!data) {
    return null;
  }
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}
var avatars_default = new Avatars();

// src/userscript.ts
var safeOrigin = /^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?(\/[a-zA-Z0-9._~/-]*)?$/;
function fetchRules(avatarUrls) {
  const hosts = /* @__PURE__ */ new Set();
  const prefixes = /* @__PURE__ */ new Set();
  for (const raw of avatarUrls) {
    const prefix = raw.slice(0, raw.indexOf("{nick}"));
    try {
      const url = new URL(prefix);
      if (url.protocol === "https:" && /^[a-zA-Z0-9.-]+$/.test(url.hostname)) {
        hosts.add(url.hostname);
        prefixes.add(url.href);
      }
    } catch {
    }
  }
  return { hosts: [...hosts].sort(), prefixes: [...prefixes].sort() };
}
function userscriptVersion(avatarUrls, version2) {
  const script = render({ origin: "https://lounge.example", avatarUrls, version: "" });
  if (!script) {
    return null;
  }
  let hash = 0;
  for (const c of script) {
    hash = (hash * 31 + c.charCodeAt(0)) % 1000000007;
  }
  return `${version2}.${hash}`;
}
function buildUserscript(options) {
  const version2 = userscriptVersion(options.avatarUrls, options.version);
  return version2 && render({ ...options, version: version2 });
}
function render(options) {
  const origin = options.origin.replace(/\/+$/, "");
  if (!safeOrigin.test(origin)) {
    return null;
  }
  const { hosts, prefixes } = fetchRules(options.avatarUrls);
  if (hosts.length === 0) {
    return null;
  }
  const scriptUrl = options.scriptUrl && safeOrigin.test(options.scriptUrl.replace(/\.user\.js$/, "")) ? options.scriptUrl : null;
  const meta = [
    "// ==UserScript==",
    "// @name         Tracker avatars for The Lounge",
    `// @namespace    ${origin}`,
    `// @version      ${options.version}`,
    "// @description  Lets your Lounge fetch tracker profile pictures through your own tracker login. The server decides what to fetch, keeps it slow and caches the images.",
    `// @match        ${origin}/*`,
    ...hosts.map((h) => `// @connect      ${h}`),
    ...scriptUrl ? [`// @updateURL    ${scriptUrl}`, `// @downloadURL  ${scriptUrl}`] : [],
    "// @grant        GM_xmlhttpRequest",
    "// @run-at       document-idle",
    "// @noframes",
    "// ==/UserScript=="
  ].join("\n");
  return `${meta}

/*
 * Made by your Lounge for ${JSON.stringify(origin).slice(1, -1)}. It only fetches avatar
 * addresses of the trackers your Lounge knows, at most one every 10 seconds, and only
 * on your Lounge's pages. Reinstall it from your Lounge when its trackers change.
 */

(() => {
	"use strict";

	if (!document.querySelector('meta[name="application-name"][content="The Lounge"]')) {
		return;
	}

	const VERSION = ${JSON.stringify(options.version)};
	const HOSTS = ${JSON.stringify(hosts)};
	const ALLOWED_PREFIXES = ${JSON.stringify(prefixes)};
	const MIN_GAP_MS = 10000;
	const MAX_BYTES = 3 * 1024 * 1024;

	let lastFetchAt = 0;

	const send = (name, payload) =>
		window.dispatchEvent(new CustomEvent(name, {detail: JSON.stringify(payload)}));
	const announce = () => send("tl-avatar-fetcher-ready", {hosts: HOSTS, version: VERSION});

	const header = (raw, name) => {
		const m = new RegExp("^" + name + ":\\\\s*(.*)$", "im").exec(raw || "");
		return m ? m[1].trim() : "";
	};

	const blobToDataUrl = (blob) =>
		new Promise((resolve) => {
			const r = new FileReader();
			r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
			r.onerror = () => resolve("");
			r.readAsDataURL(blob);
		});

	window.addEventListener("tl-avatar-fetcher-ping", announce);

	window.addEventListener("tl-avatar-fetch", (e) => {
		let job;

		try {
			job = JSON.parse(e.detail);
		} catch {
			return;
		}

		if (!job || typeof job.id !== "string" || typeof job.url !== "string") {
			return;
		}

		const reply = (r) => send("tl-avatar-result", {id: job.id, ...r});

		if (!ALLOWED_PREFIXES.some((p) => job.url.startsWith(p)) || job.url.length > 512) {
			return reply({status: 0});
		}

		const now = Date.now();

		if (now - lastFetchAt < MIN_GAP_MS) {
			return reply({status: 0});
		}

		lastFetchAt = now;

		const headers = {};

		if (typeof job.ifModifiedSince === "string" && job.ifModifiedSince.length < 64) {
			headers["If-Modified-Since"] = job.ifModifiedSince;
		}

		GM_xmlhttpRequest({
			method: "GET",
			url: job.url,
			headers,
			responseType: "blob",
			timeout: 30000,
			onload: async (res) => {
				const contentType = header(res.responseHeaders, "content-type");
				const result = {
					status: res.status,
					contentType,
					lastModified: header(res.responseHeaders, "last-modified"),
					finalUrl: res.finalUrl || job.url,
				};

				if (res.status === 200 && /^image\\//i.test(contentType) && res.response && res.response.size <= MAX_BYTES) {
					result.dataUrl = await blobToDataUrl(res.response);
				}

				reply(result);
			},
			onerror: () => reply({status: 0}),
			ontimeout: () => reply({status: 0}),
		});
	});

	announce();
})();
`;
}

// src/presets.ts
var presetAvatarUrls = {
  SP: { url: "https://cdn.seedpool.org/{nick}.{ext}", direct: true },
  ATH: "https://aither.cc/authenticated-images/user-avatars/{nick}",
  IHD: "https://infinityhd.net/authenticated-images/user-avatars/{nick}",
  ULCX: "https://upload.cx/authenticated-images/user-avatars/{nick}",
  MNS: "https://midnightscene.cc/authenticated-images/user-avatars/{nick}",
  ZNTH: "https://znth.cx/authenticated-images/user-avatars/{nick}",
  "OE+": "https://onlyencodes.cc/files/img/{nick}.png"
};
function avatarUrlsFrom(setting) {
  const result = {};
  for (const [id, value] of Object.entries(presetAvatarUrls)) {
    result[id] = typeof value === "string" ? { url: value } : value;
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

// src/server.ts
var here = path2.dirname(fileURLToPath(import.meta.url));
var version = (() => {
  try {
    return String(
      JSON.parse(fs2.readFileSync(path2.join(here, "package.json"), "utf-8")).version
    );
  } catch {
    return "0.0.0";
  }
})();
var argsObject = (args) => args && typeof args === "object" && !Array.isArray(args) ? args : null;
function onServerStart(api) {
  const adv = api.Advanced;
  if (!adv || adv.version !== 1) {
    api.Logger.warn(
      "Needs The Lounge's advanced package API v1: thelounge packages allow thelounge-tracker-avatars"
    );
    return;
  }
  const settings = () => ({
    enable: true,
    ratePerMinute: 5,
    directPerMinute: 60,
    refreshDays: 30,
    notFoundDays: 7,
    ...adv.config()
  });
  const avatarUrls = () => avatarUrlsFrom(settings().avatarUrls);
  const trackersOf = (network) => {
    const urls = avatarUrls();
    return network.trackers.map((t) => ({
      id: t.id,
      channels: t.channels,
      avatars: Boolean(urls[t.id])
    }));
  };
  avatars_default.init({
    dir: path2.join(api.Config.getPersistentStorageDir(), "cache"),
    deps: {
      settings,
      source: (id) => adv.trackers.get(id) && avatarUrls()[id] || null,
      fetchDirect,
      trackersForNetwork: (network) => trackersOf(network),
      log: { info: (m) => api.Logger.info(m), warn: (m) => api.Logger.warn(m) }
    },
    users: () => adv.users.list().map((u) => ({
      name: u.name,
      networks: u.networks,
      emit: (event, data) => adv.push.toUser(u.name, event, data)
    }))
  });
  adv.events.on("message", (e) => {
    if (e.message.self || !["message", "action"].includes(e.message.type)) {
      return;
    }
    avatars_default.noteSpeaker(
      e.network,
      e.message.nick,
      e.channel.type === "query" ? { query: true } : { channel: e.channel.name }
    );
  });
  adv.events.on("socket:disconnect", (e) => avatars_default.unregisterFetcher(e.socketId));
  const userscriptUrls = () => {
    const urls = avatarUrls();
    const used = adv.users.list().flatMap((u) => u.networks.flatMap((n) => n.trackers)).map((t) => urls[t.id]).filter((s) => s && !s.direct).map((s) => s.url);
    return [...new Set(used)];
  };
  adv.rpc.register("list", (ctx) => ({
    trackers: [
      ...new Set(
        ctx.client.networks.flatMap(
          (n) => trackersOf(n).filter((t) => t.avatars).map((t) => t.id)
        )
      )
    ],
    // Names of the ones only a browser with the userscript can fetch
    browserTrackers: [
      ...new Set(
        ctx.client.networks.flatMap(
          (n) => n.trackers.filter((t) => avatarUrls()[t.id] && !avatarUrls()[t.id].direct).map((t) => adv.trackers.get(t.id)?.name ?? t.id)
        )
      )
    ],
    // What the userscript in the browser should be, to tell when it's outdated
    userscriptVersion: userscriptVersion(userscriptUrls(), version),
    avatars: avatars_default.listFor({ networks: ctx.client.networks })
  }));
  adv.rpc.register("fetcher", (ctx, args) => {
    avatars_default.registerFetcher(
      ctx.socketId,
      ctx.client.name,
      argsObject(args)?.hosts,
      (job) => adv.push.toSocket(ctx.socketId, "fetch", job)
    );
    return true;
  });
  adv.rpc.register("part", (ctx, input) => {
    const args = argsObject(input);
    return avatars_default.handlePart(ctx.socketId, args?.id, args?.data);
  });
  adv.rpc.register("result", (ctx, args) => {
    const result = argsObject(args);
    if (result) {
      avatars_default.handleResult(ctx.socketId, result);
    }
    return true;
  });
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
    const chan = typeof args.channel === "string" ? network.channels.find((c) => c.name === args.channel) : void 0;
    const scope = !chan ? void 0 : chan.type === "query" ? { query: true } : { channel: chan.name };
    const refresh = args.refresh === true;
    const trackers = avatars_default.trackersFor(network, scope);
    await Promise.all(
      trackers.map((tracker) => {
        avatars_default.want(tracker, nick, 1, refresh);
        return avatars_default.settled(tracker, nick, refresh);
      })
    );
    return !refresh || !trackers.some((tracker) => avatars_default.isLookingUp(tracker, nick));
  });
  adv.routes.getPublic("img", (req, res, file) => {
    if (!avatars_default.enabled || !avatarFileRegex.test(file)) {
      res.status(404).send("Not found");
      return;
    }
    res.setHeader("Content-Type", avatarContentTypes[file.slice(file.lastIndexOf(".") + 1)]);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.sendFile(file, { root: avatars_default.getDir() }, (err) => {
      if (err && !res.headersSent) {
        res.setHeader("Cache-Control", "no-store");
        res.status(404).type("text/plain").send("Not found");
      }
    });
  });
  adv.routes.getPublic("userscript.user.js", (req, res) => {
    const configured = settings().publicUrl;
    const base = String(req.originalUrl || "").split("/packages/")[0];
    const origin = typeof configured === "string" && configured ? configured : `${req.protocol}://${req.get("host")}${base}`;
    const script = buildUserscript({
      origin,
      avatarUrls: userscriptUrls(),
      version,
      scriptUrl: `${origin.replace(/\/+$/, "")}/packages/thelounge-tracker-avatars/x/userscript.user.js`
    });
    if (!script) {
      res.status(404).type("text/plain").send(
        "None of your trackers need the userscript, or the Lounge's address couldn't be told."
      );
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.type("text/javascript").send(script);
  });
}
export {
  onServerStart
};
