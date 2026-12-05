// node scripts/replay.mjs <history.json> [--unknown]
// history.json: [{ artist, title, album, mbMs, status, fileSec, r1, r2 }] where r1/r2 are Tidal track-search results
// ({ id, title, version, artists: [name], album, dur }). Scores the matcher against the length of the file that was really downloaded.
import fs from "node:fs";
import { pickCandidates } from "../match.js";

const [file, ...flags] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const config = { allowUnknownLength: flags.includes("--unknown") };
const candidatesOf = (t) => {
  const seen = new Map();
  for (const list of [t.r1 ?? [], t.r2 ?? []]) for (const c of list) seen.set(c.id, { id: c.id, title: c.title, version: c.version, artists: c.artists, album: c.album, duration: c.dur, popularity: c.popularity });
  return [...seen.values()];
};
const done = data.filter((t) => t.status === "done" && t.fileSec);
const failed = data.filter((t) => t.status === "failed");
let accepted = 0, within3 = 0, within12 = 0, wrong = [];
const how = {};
for (const t of done) {
  const picked = pickCandidates({ artist: t.artist, title: t.title, album: t.album, durationMs: t.mbMs }, candidatesOf(t), config)[0];
  if (!picked) continue;
  accepted += 1;
  how[picked.how] = (how[picked.how] ?? 0) + 1;
  const delta = Math.abs(picked.candidate.duration - t.fileSec);
  if (delta <= 3) within3 += 1; else if (delta <= 12) within12 += 1; else wrong.push([t, picked]);
}
console.log(`fetched tracks with a known file length: ${done.length}`);
console.log(`accepted ${accepted} | length within 3 s of the fetched file: ${within3} | within 12 s: ${within12} | more than 12 s off: ${wrong.length}`);
console.log("accepted by", how);
for (const [t, p] of wrong.slice(0, 12)) console.log(`  WRONG? ${t.artist.slice(0, 10)} | ${t.title.slice(0, 32)} (mb ${t.mbMs && Math.round(t.mbMs / 1000)}s, file ${Math.round(t.fileSec)}s) -> '${p.candidate.title}' ${Math.round(p.candidate.duration)}s | ${p.candidate.album}`);
const offered = failed.filter((t) => pickCandidates({ artist: t.artist, title: t.title, album: t.album, durationMs: t.mbMs }, candidatesOf(t), config).length);
console.log(`failed tracks (no source delivered) that get an acceptable Tidal track: ${offered.length} of ${failed.length}`);
