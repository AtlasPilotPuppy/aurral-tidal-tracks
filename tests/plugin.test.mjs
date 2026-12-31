import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import plugin, { readSettings, findTracks, toResult, saveTrack, checkTrack, dropTrack, clearQueueCache } from "../index.js";
import manifest from "../manifest.json" with { type: "json" };

const KEY = "test-key";
const item = (id, title, artist, album, duration, extra = {}) => ({ id, title, duration, popularity: 10, artists: [{ name: artist }], album: { title: album }, ...extra });

async function fakeTidarr(handlers = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      calls.push({ method: req.method, path: url.pathname, query: url.search, key: req.headers["x-api-key"], body });
      if (req.headers["x-api-key"] !== KEY) { res.writeHead(403); return res.end("{}"); }
      const answer = handlers[`${req.method} ${url.pathname}`]?.({ url, body });
      // Tidarr pages its queue list and answers ONE item unless `limit` says otherwise (seen live 2026-12-07: 461 queued, 1 listed).
      if (req.method === "GET" && url.pathname === "/api/queue/list" && Array.isArray(answer?.json?.queue)) {
        const all = answer.json.queue;
        const limit = Number(url.searchParams.get("limit") ?? 1);
        answer.json = { total: all.length, limit, offset: 0, queue: all.slice(0, limit) };
      }
      res.writeHead(answer?.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answer?.json ?? {}));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Settings exactly as Aurral hands them over: booleans false, an untouched field absent.
const settingsFor = (url, extra = {}) => ({ tidarrUrl: url, tidarrApiKey: KEY, allowUnknownLength: false, ...extra });

test("the manifest is valid and its safe defaults are what Aurral's untouched settings mean", () => {
  assert.equal(manifest.id, "tidal-tracks");
  assert.ok(manifest.priority >= 1 && manifest.priority <= 1000);
  for (const setting of manifest.settings) assert.ok(setting.key && setting.label && ["text", "password", "number", "boolean"].includes(setting.type), setting.key);
  for (const setting of manifest.settings.filter((entry) => entry.placeholder)) assert.ok(setting.placeholder.length <= 60);
  const config = readSettings({ tidarrUrl: "http://t:8484/", tidarrApiKey: " k ", allowUnknownLength: false });
  assert.deepEqual([config.url, config.apiKey, config.downloadsFolder, config.quality, config.maxGapSeconds, config.maxResults, config.allowUnknownLength], ["http://t:8484", "k", "/downloads", "max", 10, 3, false]);
});

test("a search asks Tidal for the song without its notes, sends the key as a header, and offers the requested title word for word", async () => {
  const tidarr = await fakeTidarr({
    "GET /proxy/tidal/v1/search": () => ({ json: { tracks: { items: [item(3047468, "Driver 8", "R.E.M.", "Driver 8", 203.8, { version: "Remastered 2006" }), item(1, "Driver 8 (Live)", "R.E.M.", "Live at the Olympia", 224)] } } }),
  });
  try {
    const track = { artist: "R.E.M.", title: "Driver 8", album: "Fables of the Reconstruction", durationMs: 204000 };
    const picked = await findTracks(track, settingsFor(tidarr.url));
    assert.equal(picked.length, 1);
    const result = toResult(track, picked[0]);
    assert.deepEqual([result.id, result.title, result.artist, result.album, result.durationMs, result.format], ["3047468", "Driver 8", "R.E.M.", "Fables of the Reconstruction", 203800, "flac"]);
    const call = tidarr.calls[0];
    assert.equal(call.key, KEY);
    assert.ok(!call.query.includes(KEY), "the key is not in the URL");
    assert.equal(new URLSearchParams(call.query).get("query"), "R.E.M. Driver 8");
    assert.equal(tidarr.calls.length, 1, "a length that agrees to the second needs no second search");
  } finally {
    await tidarr.close();
  }
});

test("a search that cannot reach Tidal says so instead of reporting nothing found, and never shows the key", async () => {
  const tidarr = await fakeTidarr({ "GET /proxy/tidal/v1/search": () => ({ status: 500 }) });
  try {
    await assert.rejects(findTracks({ artist: "A", title: "B", durationMs: 1 }, settingsFor(tidarr.url)), (error) => /Tidal could not be searched: Tidarr answered 500/u.test(error.message) && !error.message.includes(KEY));
    await assert.rejects(findTracks({ artist: "A", title: "B", durationMs: 1 }, { tidarrUrl: tidarr.url }), /API key/u);
  } finally {
    await tidarr.close();
  }
});

let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }

test("a download is queued as a Tidarr item, and once finished the file is retagged and handed to Aurral, then Tidarr's copy is removed", { skip: !hasFfmpeg }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const downloads = path.join(root, "downloads");
  const directory = path.join(root, "out");
  const dataFolder = path.join(root, "data");
  let queue = [];
  const tidarr = await fakeTidarr({
    "POST /api/save": ({ body }) => { queue = [{ ...body.item, status: "queue_download" }]; return { status: 201 }; },
    "GET /api/queue/list": () => ({ json: { total: queue.length, queue } }),
    "DELETE /api/remove": ({ body }) => { queue = queue.filter((entry) => entry.id !== body.id); return { status: 204 }; },
  });
  try {
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: downloads }));
    const result = toResult({ artist: "R.E.M.", title: "Driver 8", album: "Fables" }, { candidate: { id: "3047468", title: "Driver 8", album: "Driver 8", duration: 203.8 } });
    const id = await saveTrack({ config, result, dataFolder, now: () => Date.now() });
    assert.match(id, /^aurral-3047468-/u);
    const saved = tidarr.calls.find((call) => call.path === "/api/save").body.item;
    assert.deepEqual([saved.type, saved.source, saved.status, saved.url, saved.quality], ["track", "lidarr", "queue_download", "https://www.tidal.com/track/3047468", "max"]);

    assert.deepEqual(await checkTrack({ config, id, directory, dataFolder }), { done: false });

    queue[0].status = "finished";
    clearQueueCache();
    await mkdir(path.join(downloads, id, "R.E.M", "Driver 8"), { recursive: true });
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", "-metadata", "title=Driver 8 (Remastered 2006)", path.join(downloads, id, "R.E.M", "Driver 8", "01. Driver 8.flac")]);
    const done = await checkTrack({ config, id, directory, dataFolder });
    assert.deepEqual(done, { done: true, path: "3047468.flac" });
    const tags = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format_tags=title,artist,album,comment", "-of", "compact=p=0", path.join(directory, done.path)]).toString();
    assert.ok(tags.includes("tag:title=Driver 8|"), `the requested title, without Tidal's note: ${tags}`);
    assert.ok(tags.includes("tag:artist=R.E.M.|") || tags.includes("tag:artist=R.E.M.\n"), tags);
    assert.ok(tags.includes("tag:album=Fables"), tags);
    assert.ok(tags.includes("tag:comment=tidal-tracks 3047468"), tags);
    assert.equal(await stat(path.join(downloads, id)).catch(() => null), null, "Tidarr's copy is removed");
    assert.equal(queue.length, 0);
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Found live 2026-12-04: Tidal's file carries its own album's track number; retagged to the requested album it looked like a different
// track of that album and Aurral refused it ("sibling-track-index").
test("the file's track and disc numbers follow the request, not Tidal's own album", { skip: !hasFfmpeg }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const downloads = path.join(root, "downloads");
  let queue = [];
  const tidarr = await fakeTidarr({
    "POST /api/save": ({ body }) => { queue = [{ ...body.item, status: "finished" }]; return { status: 201 }; },
    "GET /api/queue/list": () => ({ json: { queue } }),
    "DELETE /api/remove": () => ({ status: 204 }),
  });
  const tags = (file) => Object.fromEntries(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format_tags", "-of", "compact=p=0:nk=0", file]).toString().trim().split("|").map((pair) => pair.replace(/^tag:/u, "").split("=")));
  try {
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: downloads }));
    for (const [requested, expected] of [[{ trackNumber: 10, discNumber: 2 }, { track: "10", disc: "2" }], [{}, { track: undefined, disc: undefined }]]) {
      const track = { artist: "Asha Bhosle", title: "Jane Kaisa Hai", album: "The Golden Collection", ...requested };
      const result = toResult(track, { candidate: { id: "4455", title: "Jane Kaisa Hai", album: "Another Album", duration: 282 } });
      const id = await saveTrack({ config, result, dataFolder: root, now: () => Math.floor(Date.now() + Math.random() * 1000) });
      await mkdir(path.join(downloads, id, "x"), { recursive: true });
      execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", "-metadata", "track=3", "-metadata", "disc=1", path.join(downloads, id, "x", "03. Jane Kaisa Hai.flac")]);
      const done = await checkTrack({ config, id, directory: path.join(root, "out"), dataFolder: root });
      const found = tags(path.join(root, "out", done.path));
      assert.deepEqual([found.track, found.disc], [expected.track, expected.disc], JSON.stringify(requested));
    }
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a failed Tidarr item fails the download, and a discard removes what Tidarr still holds", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  let queue = [{ id: "aurral-9-x1", status: "error", errorMessage: "rate limited" }];
  const tidarr = await fakeTidarr({ "GET /api/queue/list": () => ({ json: { queue } }), "DELETE /api/remove": ({ body }) => { queue = queue.filter((entry) => entry.id !== body.id); return { status: 204 }; } });
  try {
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: path.join(root, "d") }));
    await assert.rejects(checkTrack({ config, id: "aurral-9-x1", directory: path.join(root, "o"), dataFolder: root }), /rate limited/u);
    await dropTrack({ config, id: "aurral-9-x1", dataFolder: root });
    assert.equal(queue.length, 0);
    await assert.rejects(checkTrack({ config, id: "../etc", directory: root, dataFolder: root }), /not a download of this plugin/u);
    await assert.rejects(checkTrack({ config, id: "aurral-9-gone", directory: root, dataFolder: root }), /no file/u);
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Found live 2026-12-07: 460 tracks were saved at ~40 a minute into a Tidarr that downloads ~8 a minute. The plugin read only the first page of
// Tidarr's queue list (limit defaults to 1), took every other waiting track for a lost one and gave up on it after 15 minutes: 270 tracks fell
// to Soulseek although Tidal had them.
test("a track waiting deep in Tidarr's queue is read from the whole list and is not given up on", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const start = Date.now();
  const waiting = (id) => ({ id, status: "queue_download" });
  const queue = [{ id: "999", status: "download" }, waiting("aurral-1-aaaa"), waiting("aurral-2-bbbb"), waiting(`aurral-3-${start.toString(36)}`)];
  const tidarr = await fakeTidarr({ "GET /api/queue/list": () => ({ json: { queue } }) });
  try {
    clearQueueCache();
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: path.join(root, "d") }));
    const id = `aurral-3-${start.toString(36)}`;
    const args = { config, id, directory: path.join(root, "o"), dataFolder: root };
    assert.deepEqual(await checkTrack({ ...args, now: () => start + 20 * 60_000 }), { done: false }, "20 minutes in the queue is normal");
    assert.deepEqual(await checkTrack({ ...args, now: () => start + 5 * 3_600_000 }), { done: false });
    assert.ok(tidarr.calls.every((call) => new URLSearchParams(call.query).get("limit") === "1000"), "the whole list is asked for, not Tidarr's default page of one");
    clearQueueCache();
    await assert.rejects(checkTrack({ ...args, now: () => start + 7 * 3_600_000 }), /within 6 hours/u, "only a Tidarr that never finishes is given up on");
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("one request for Tidarr's queue serves every poll in a short window", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const start = Date.now();
  const ids = [1, 2, 3, 4, 5].map((n) => `aurral-${n}-${start.toString(36)}`);
  const tidarr = await fakeTidarr({ "GET /api/queue/list": () => ({ json: { queue: ids.map((id) => ({ id, status: "queue_download" })) } }) });
  try {
    clearQueueCache();
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: path.join(root, "d") }));
    for (const id of ids) assert.deepEqual(await checkTrack({ config, id, directory: root, dataFolder: root, now: () => start }), { done: false });
    assert.equal(tidarr.calls.filter((call) => call.path === "/api/queue/list").length, 1);
    await checkTrack({ config, id: ids[0], directory: root, dataFolder: root, now: () => start + 4000 });
    assert.equal(tidarr.calls.filter((call) => call.path === "/api/queue/list").length, 2, "a fresh list after the window");
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a track that is not in Tidarr's list at all is still given up on after 15 minutes without a file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const start = Date.now();
  const tidarr = await fakeTidarr({ "GET /api/queue/list": () => ({ json: { queue: [{ id: "someone-else", status: "queue_download" }] } }) });
  try {
    clearQueueCache();
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: path.join(root, "d") }));
    const args = { config, id: `aurral-7-${start.toString(36)}`, directory: path.join(root, "o"), dataFolder: root };
    assert.deepEqual(await checkTrack({ ...args, now: () => start + 14 * 60_000 }), { done: false });
    await assert.rejects(checkTrack({ ...args, now: () => start + 16 * 60_000 }), /no file/u);
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Kept from 2026-12-04: Tidarr may also finish an item and drop it from the list while its folder is still being written.
test("a download Tidarr's list does not show is still downloading until it has had time and left no file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const tidarr = await fakeTidarr({ "POST /api/save": () => ({ status: 201 }), "GET /api/queue/list": () => ({ json: { queue: [] } }), "DELETE /api/remove": () => ({ status: 204 }) });
  try {
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: path.join(root, "d") }));
    const result = { id: "5", data: { id: "5", title: "t", artist: "a", album: "b" } };
    const id = await saveTrack({ config, result, dataFolder: root, now: () => Date.now() });
    const args = { config, id, directory: path.join(root, "o"), dataFolder: root };
    assert.deepEqual(await checkTrack(args), { done: false });
    assert.deepEqual(await checkTrack({ ...args, now: () => Date.now() + 14 * 60_000 }), { done: false });
    await assert.rejects(checkTrack({ ...args, now: () => Date.now() + 16 * 60_000 }), /no file/u);
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("an unlisted download with a file is handed over only once the file has stopped growing", { skip: !hasFfmpeg }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "tidal-tracks-"));
  const downloads = path.join(root, "downloads");
  const tidarr = await fakeTidarr({ "POST /api/save": () => ({ status: 201 }), "GET /api/queue/list": () => ({ json: { queue: [] } }), "DELETE /api/remove": () => ({ status: 204 }) });
  try {
    const config = readSettings(settingsFor(tidarr.url, { downloadsFolder: downloads }));
    const result = { id: "77", data: { id: "77", title: "Song", artist: "Artist", album: "Album" } };
    const id = await saveTrack({ config, result, dataFolder: root });
    const args = { config, id, directory: path.join(root, "out"), dataFolder: root };
    await mkdir(path.join(downloads, id, "A", "B"), { recursive: true });
    const file = path.join(downloads, id, "A", "B", "01. Song.flac");
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", file]);
    assert.deepEqual(await checkTrack(args), { done: false }, "the first sight of a file: it may still be written");
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "2", file]);
    assert.deepEqual(await checkTrack(args), { done: false }, "it grew since the last look");
    assert.deepEqual(await checkTrack(args), { done: true, path: "77.flac" });
    assert.equal(await stat(path.join(downloads, id)).catch(() => null), null, "Tidarr's copy is removed");
  } finally {
    await tidarr.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("the plugin exports every function its manifest declares", () => {
  assert.equal(typeof plugin.test, "function");
  for (const name of ["search", "download", "status", "discard"]) assert.equal(typeof plugin.downloadSource[name], "function", name);
});

test("the plugin supplies upgrades and passes the user's current tier to the matcher; Tidal's AAC-only copies are never offered", async () => {
  assert.equal(manifest.downloadSource?.upgrades, true);
  const tidarr = await fakeTidarr({
    "GET /proxy/tidal/v1/search": () => ({ json: { tracks: { items: [
      item(13013031, "Raga Bilawal", "Bhimsen Joshi", "Raga By Sunrise", 909, { audioQuality: "HIGH", mediaMetadata: { tags: [] } }),
      item(386659154, "Raga Bilawal", "Pandit Bhimsen Joshi", "Thaat Bilawal", 906, { audioQuality: "LOSSLESS", mediaMetadata: { tags: ["LOSSLESS"] } }),
    ] } } }),
  });
  try {
    const track = { artist: "Bhimsen Joshi", title: "Raga Bilawal", album: "Maestro's Choice", durationMs: 907800 };
    const settings = settingsFor(tidarr.url);
    for (const upgrade of [{ currentTier: "mp3-320" }, { currentTier: null }, null]) {
      const offers = await plugin.downloadSource.search({ settings, track, upgrade });
      assert.deepEqual(offers.map((entry) => [entry.id, entry.format]), [["386659154", "flac"]], JSON.stringify(upgrade));
    }
    assert.deepEqual(await plugin.downloadSource.search({ settings, track, upgrade: { currentTier: "flac-standard" } }), []);
  } finally {
    await tidarr.close();
  }
});

test("when nothing is offered the plugin logs what Tidal had and why the closest track was refused", async () => {
  const tidarr = await fakeTidarr({
    "GET /proxy/tidal/v1/search": () => ({ json: { tracks: { items: [item(1, "Praise You", "Fatboy Slim", "You've Come A Long Way Baby", 323)] } } }),
  });
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    const picked = await findTracks({ artist: "Fatboy Slim", title: "Praise You", album: "The Greatest Hits: Why Try Harder", durationMs: 227973 }, settingsFor(tidarr.url));
    assert.deepEqual(picked, []);
  } finally {
    console.log = log;
    await tidarr.close();
  }
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Nothing offered for "Fatboy Slim - Praise You" \(228 s\): Tidal returned 1 tracks, 1 by this artist; closest "Praise You" on "You've Come A Long Way Baby", 323 s: length differs by 95s/);
  assert.ok(!lines[0].includes(KEY));
});

test("a long joined title Tidal spells differently is found by its first words, asked only when the full title finds nothing", async () => {
  const tidarr = await fakeTidarr({
    "GET /proxy/tidal/v1/search": ({ url }) => ({ json: { tracks: { items: url.searchParams.get("query") === "Jasraj Rajan Ke Sirtaj" ? [item(5, "Rajan Ke Sirtaj Kahe Itno Itarake", "Pandit Jasraj", "Icons of Indian Music", 1691)] : [] } } }),
  });
  try {
    const picked = await findTracks({ artist: "Pandit Jasraj", title: "Rajan Ke Sirtaj and Kahe Itna Itrave", durationMs: 1692000 }, settingsFor(tidarr.url));
    assert.deepEqual(picked.map((entry) => entry.candidate.id), ["5"]);
    assert.deepEqual(tidarr.calls.map((call) => new URLSearchParams(call.query).get("query")), ["Jasraj Rajan Ke Sirtaj and Kahe Itna Itrave", "Rajan Ke Sirtaj and Kahe Itna Itrave", "Jasraj Rajan Ke Sirtaj"]);
  } finally {
    await tidarr.close();
  }
});

test("a lossy-only copy is offered as a last resort when that is switched on, and never beside a lossless one or as an upgrade", async () => {
  const lossy = item(1, "Driver 8", "R.E.M.", "Old Tape", 204, { audioQuality: "HIGH" });
  const atmos = item(2, "Driver 8", "R.E.M.", "Surround", 204, { audioQuality: "LOW", mediaMetadata: { tags: ["DOLBY_ATMOS"] } });
  const lossless = item(3, "Driver 8", "R.E.M.", "Fables", 208, { audioQuality: "LOSSLESS" });
  let items = [lossy, atmos];
  const tidarr = await fakeTidarr({ "GET /proxy/tidal/v1/search": () => ({ json: { tracks: { items } } }) });
  try {
    const track = { artist: "R.E.M.", title: "Driver 8", album: "Fables of the Reconstruction", durationMs: 204000 };
    const offer = async (extra, upgrade = null) =>
      (await findTracks(track, settingsFor(tidarr.url, extra), fetch, upgrade)).map((entry) => toResult(track, entry)).map((result) => [result.id, result.format, result.lastResort === true]);
    assert.deepEqual(await offer({ lossyLastResort: false }), []);
    assert.deepEqual(await offer({ lossyLastResort: true }), [["1", "m4a", true]]);
    assert.deepEqual(await offer({ lossyLastResort: true }, { currentTier: null }), []);
    items = [lossy, lossless];
    assert.deepEqual(await offer({ lossyLastResort: true }), [["3", "flac", false]]);
  } finally {
    await tidarr.close();
  }
});
