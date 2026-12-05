import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pickCandidates, searchQueries } from "./match.js";

const run = promisify(execFile);
const AUDIO = /\.(flac|m4a|mp3|wav|ogg|opus)$/iu;
const SEARCH_TIMEOUT_MS = 20_000;

export function readSettings(settings = {}) {
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  };
  return {
    url: String(settings.tidarrUrl ?? "").trim().replace(/\/+$/u, ""),
    apiKey: String(settings.tidarrApiKey ?? "").trim(),
    downloadsFolder: String(settings.downloadsFolder || "/downloads").trim().replace(/\/+$/u, "") || "/downloads",
    quality: ["max", "high", "normal", "low"].includes(String(settings.quality || "").trim()) ? String(settings.quality).trim() : "max",
    maxGapSeconds: number(settings.maxGapSeconds, 10, 1, 10),
    maxResults: Math.round(number(settings.maxResults, 3, 1, 10)),
    // Aurral gives a boolean setting the value false until it is turned on, so the safe behaviour is what false means.
    allowUnknownLength: settings.allowUnknownLength === true,
  };
}

function need(config) {
  if (!config.url) throw new Error("Set Tidarr's address in this plugin's settings");
  if (!config.apiKey) throw new Error("Set Tidarr's API key in this plugin's settings");
}

// The key travels in a header, never in a URL, so it cannot end up in an error message or a log.
async function tidarr(config, route, { method = "GET", body, fetchFn = fetch, timeoutMs = SEARCH_TIMEOUT_MS } = {}) {
  need(config);
  const response = await fetchFn(`${config.url}${route}`, {
    method,
    headers: { "X-Api-Key": config.apiKey, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 401 || response.status === 403) throw new Error("Tidarr refused the API key");
  if (!response.ok) throw new Error(`Tidarr answered ${response.status}`);
  return response;
}

const toCandidate = (item) => ({
  id: String(item.id),
  title: String(item.title ?? ""),
  version: item.version ?? null,
  artists: (item.artists ?? []).map((artist) => String(artist.name ?? "")),
  album: item.album?.title ?? "",
  duration: Number(item.duration) || 0,
  popularity: Number(item.popularity) || 0,
  audioQuality: item.audioQuality ?? null,
  tags: item.mediaMetadata?.tags ?? [],
});

async function searchTidal(config, query, fetchFn) {
  const route = `/proxy/tidal/v1/search?${new URLSearchParams({ query, types: "TRACKS", limit: "20", countryCode: "US" })}`;
  const body = await (await tidarr(config, route, { fetchFn })).json();
  return (body?.tracks?.items ?? []).map(toCandidate);
}

export async function findTracks(track, settings, fetchFn = fetch, upgrade = null) {
  const config = { ...readSettings(settings), upgrade };
  need(config);
  const seen = new Map();
  const failures = [];
  let asked = 0;
  for (const query of searchQueries(track)) {
    asked += 1;
    try {
      for (const candidate of await searchTidal(config, query, fetchFn)) seen.set(candidate.id, candidate);
    } catch (error) {
      failures.push(error);
      continue;
    }
    const picked = pickCandidates(track, [...seen.values()], config);
    // A track whose length agrees to the second needs no second search.
    if (picked.length && picked[0].gap != null && picked[0].gap <= 2) return picked;
  }
  if (asked > 0 && failures.length === asked) throw new Error(`Tidal could not be searched: ${String(failures[0]?.message ?? failures[0]).split("\n")[0].slice(0, 160)}`);
  return pickCandidates(track, [...seen.values()], config);
}

// What Aurral is offered. The title and artist are the requested ones word for word: the plugin vouches that this Tidal track is that
// recording (it has judged the version and the length), and Aurral's own check still compares the length and the file afterwards.
export function toResult(track, entry) {
  const { candidate } = entry;
  const album = track.album || candidate.album || "";
  return {
    id: candidate.id,
    title: track.title,
    artist: track.artist,
    album,
    durationMs: Math.round(candidate.duration * 1000),
    format: "flac",
    data: { id: candidate.id, title: track.title, artist: track.artist, album, trackNumber: track.trackNumber ?? null, discNumber: track.discNumber ?? null, tidalTitle: candidate.title, tidalAlbum: candidate.album },
  };
}

const pendingFile = (dataFolder, id) => path.join(dataFolder || path.join(tmpdir(), "tidal-tracks"), "pending", `${id}.json`);
const safeId = (id) => /^[A-Za-z0-9_-]{3,80}$/u.test(String(id));

async function audioFiles(folder) {
  const found = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (AUDIO.test(entry.name) && !/\.tmp\./u.test(entry.name)) found.push(full);
    }
  };
  await walk(folder);
  return found;
}

export async function saveTrack({ config, result, dataFolder, fetchFn = fetch, now = Date.now }) {
  const trackId = String(result.data?.id ?? result.id ?? "");
  if (!/^\d{1,12}$/u.test(trackId)) throw new Error("This is not a Tidal track");
  const id = `aurral-${trackId}-${now().toString(36)}`;
  await tidarr(config, "/api/save", {
    method: "POST",
    fetchFn,
    body: { item: { id, artist: result.data.artist, title: result.data.tidalTitle || result.data.title, type: "track", status: "queue_download", quality: config.quality, url: `https://www.tidal.com/track/${trackId}`, loading: true, error: false, source: "lidarr" } },
  });
  const file = pendingFile(dataFolder, id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ trackId, title: result.data.title, artist: result.data.artist, album: result.data.album ?? "", trackNumber: result.data.trackNumber ?? null, discNumber: result.data.discNumber ?? null, savedAt: now() }));
  return id;
}

async function queueItem(config, id, fetchFn) {
  const body = await (await tidarr(config, "/api/queue/list", { fetchFn })).json();
  return (body?.queue ?? []).find((item) => String(item.id) === id) ?? null;
}

async function removeFromTidarr(config, id, fetchFn) {
  await tidarr(config, "/api/remove", { method: "DELETE", body: { id }, fetchFn }).catch(() => {});
  await rm(path.join(config.downloadsFolder, id), { recursive: true, force: true }).catch(() => {});
}

// Tidarr's queue list cannot be trusted to show a download that is waiting its turn: with several tracks saved close together it lists only the
// last and still downloads the others, their folders appearing in turn (seen live 2026-12-04, 13 saves, 11 of them "lost" and then killed by
// the discard that followed). A missing item is therefore not a failure. The folder is the evidence, and only a long wait with no file is.
const GIVE_UP_MS = 15 * 60_000;

async function readPending(dataFolder, id) {
  return JSON.parse(await readFile(pendingFile(dataFolder, id), "utf8").catch(() => "{}"));
}

// When it was saved: the marker says, and the id (`aurral-<track>-<base36 time>`) says it too for a marker that does not.
const savedAtOf = (meta, id) => Number(meta.savedAt) || parseInt(String(id).split("-").pop(), 36) || 0;

export async function checkTrack({ config, id, directory, dataFolder, fetchFn = fetch, now = Date.now }) {
  if (!safeId(id)) throw new Error("This is not a download of this plugin");
  const item = await queueItem(config, id, fetchFn);
  if (item?.status === "error") throw new Error(`Tidarr could not download the track${item.errorMessage ? `: ${String(item.errorMessage).slice(0, 120)}` : ""}`);
  if (item && item.status !== "finished") return { done: false };
  const meta = await readPending(dataFolder, id);
  const files = await audioFiles(path.join(config.downloadsFolder, id));
  if (!files.length) {
    if (item) throw new Error("Tidarr finished but left no audio file");
    if (now() - savedAtOf(meta, id) > GIVE_UP_MS) throw new Error("Tidarr has no file for this download");
    return { done: false };
  }
  if (!item) {
    // Not listed, so nothing says the file is complete: wait until it has stopped growing between two looks.
    const size = (await Promise.all(files.map((file) => stat(file).then((entry) => entry.size)))).reduce((sum, bytes) => sum + bytes, 0);
    if (meta.size !== size) {
      await writeFile(pendingFile(dataFolder, id), JSON.stringify({ ...meta, size })).catch(() => {});
      return { done: false };
    }
  }
  const source = files[0];
  const target = `${meta.trackId || id}${path.extname(source) || ".flac"}`;
  await mkdir(directory, { recursive: true });
  // The plugin vouches that this Tidal track IS the requested recording, so the file says so; the real source stays in the comment.
  const tags = [["title", meta.title], ["artist", meta.artist], ["album", meta.album]].filter(([, value]) => value);
  // Tidal's track and disc numbers belong to Tidal's album. Under the requested album's name they would read as another track of it, which
  // Aurral refuses ("sibling-track-index"), so they become the requested position, or go when the request has none (an empty value removes a tag).
  const position = [["track", meta.trackNumber], ["disc", meta.discNumber]].map(([key, value]) => [key, Number(value) > 0 ? String(Number(value)) : ""]);
  await run("ffmpeg", ["-y", "-v", "error", "-i", source, "-vn", "-c", "copy", ...[...tags, ...position].flatMap(([key, value]) => ["-metadata", `${key}=${value}`]), "-metadata", `comment=tidal-tracks ${meta.trackId || id}`, path.join(directory, target)]);
  await removeFromTidarr(config, id, fetchFn);
  await rm(pendingFile(dataFolder, id), { force: true });
  return { done: true, path: target };
}

export async function dropTrack({ config, id, dataFolder, fetchFn = fetch }) {
  if (!safeId(id)) return;
  await removeFromTidarr(config, id, fetchFn);
  await rm(pendingFile(dataFolder, id), { force: true });
}

export default {
  async test({ settings }) {
    const config = readSettings(settings);
    need(config);
    const probe = await searchTidal(config, "test", fetch).catch((error) => {
      throw new Error(`Tidarr is reachable only if it is signed in to Tidal: ${String(error.message).slice(0, 120)}`);
    });
    const folder = await stat(config.downloadsFolder).catch(() => null);
    if (!folder?.isDirectory()) throw new Error(`Aurral cannot see Tidarr's finished downloads at ${config.downloadsFolder}`);
    await run("ffmpeg", ["-version"]);
    return { message: `Tidal answered through Tidarr (${probe.length} results), finished downloads are visible at ${config.downloadsFolder}, and ffmpeg is available` };
  },
  downloadSource: {
    async search({ settings, track, upgrade }) {
      const picked = await findTracks(track, settings, fetch, upgrade ?? null);
      return picked.map((entry) => toResult(track, entry));
    },
    async download({ settings, result, dataFolder }) {
      const config = readSettings(settings);
      return { pending: await saveTrack({ config, result, dataFolder }) };
    },
    async status({ settings, id, directory, dataFolder }) {
      return checkTrack({ config: readSettings(settings), id, directory, dataFolder });
    },
    async discard({ settings, id, dataFolder }) {
      await dropTrack({ config: readSettings(settings), id, dataFolder });
    },
  },
};
