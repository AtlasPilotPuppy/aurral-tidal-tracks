// Decides whether a Tidal track is the recording a track request asks for. Pure functions: no network, no files.
//
// Why not just compare titles: Tidal writes "Driver 8 (Remastered 2006)", "Prove Yourself (Drill Version)",
// "Khayal - Dayi Piya Bin Kaise Taroge" for the MusicBrainz title "Yaman Kalyan" (the same 1275 s recording), and sells a live
// or demo take under the same name. So the match is made on the song (title without its notes), the artist, the version
// notes that change what the recording is, and the length, which is the best identity signal when the request has one.

const fold = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLowerCase();

const words = (value) =>
  fold(value)
    .replace(/&/gu, " and ")
    .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = row[j];
      row[j] = next;
    }
  }
  return row[b.length];
}

// How a Latin-letter spelling sounds: "pyaari" and "pyari", "marwa" and "marva". Other scripts are left alone.
const sound = (word) =>
  word
    .replace(/aa+/gu, "a")
    .replace(/ee+/gu, "i")
    .replace(/oo+/gu, "u")
    .replace(/w/gu, "v")
    .replace(/([a-z])\1+/gu, "$1");

export function sameWord(wanted, found) {
  if (wanted === found) return true;
  const a = sound(wanted);
  const b = sound(found);
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5) return false;
  return distance(a, b) <= (Math.min(a.length, b.length) >= 8 ? 2 : 1);
}

const HONORIFICS = new Set(["pandit", "pt", "ustad", "dr", "smt", "shri", "sri", "begum", "mr", "sir", "late", "pandita", "sangeet"]);
const STOP = new Set(["the", "a", "an", "of", "and", "in", "on", "to", "from", "vol", "volume", "part", "no", "pt"]);
// Every raga is "Raga X": the word names the kind of piece, not the piece.
const RAGA = new Set(["raga", "raag", "rag", "ragas", "raaga", "ragam", "ragini"]);

const notes = (title) => [...String(title ?? "").matchAll(/[([]([^)\]]*)[)\]]/gu)].map((match) => match[1]);

// A " - note" after the title ("Song - Remastered 2006") is a note; "Raga - Marwa - Guru Bin Gyan" is a name with dashes in it.
// Spotify also names the film a song comes from after a dash ("Hearts On Fire - From the film "Rocky IV""): left in the query, Tidal (which needs
// every word to match) returns only karaoke covers of it.
const NOTE_SEGMENT = /remaster|version|mix\b|edit\b|live\b|mono\b|stereo\b|deluxe|bonus|demo\b|take\b|session|acoustic|instrumental|remix|explicit|single\b|album\b|\b(19|20)\d\d\b|^from\b|soundtrack|motion picture|\bfilm\b|\bmovie\b/iu;

function withoutNotes(title) {
  const bare = String(title ?? "").replace(/\s*[([][^)\]]*[)\]]/gu, " ");
  const parts = bare.split(/\s+[-–—]\s+/u);
  while (parts.length > 1 && NOTE_SEGMENT.test(parts[parts.length - 1])) parts.pop();
  return parts.join(" ");
}

// The song's own words: the title without its notes.
function songWords(title) {
  return words(withoutNotes(title)).filter((word) => !RAGA.has(word) && !STOP.has(word));
}

// Every word of a title, notes and Tidal's separate version field included.
function allWords(title, version) {
  return words(`${title ?? ""} ${version ?? ""}`).filter((word) => !RAGA.has(word) && !STOP.has(word));
}

// Notes that change WHAT the recording is. "Remastered 2006", "Deluxe", "Explicit", "Original Album Version" do not.
const CONTRADICTING = new Map([
  ["live", "live"],
  ["demo", "demo"],
  ["demos", "demo"],
  ["alternate", "alternate"],
  ["alternative", "alternate"],
  ["alt", "alternate"],
  ["remix", "remix"],
  ["rmx", "remix"],
  ["acoustic", "acoustic"],
  ["instrumental", "instrumental"],
  ["karaoke", "karaoke"],
  ["atmos", "atmos"],
  ["cover", "cover"],
  ["tribute", "tribute"],
  ["rehearsal", "rehearsal"],
  ["session", "session"],
  ["sessions", "session"],
  ["unplugged", "unplugged"],
  ["slowed", "slowed"],
  ["reverb", "reverb"],
  ["nightcore", "nightcore"],
  ["8d", "8d"],
]);
// Where the recording was made. A live album's MusicBrainz title often has no "(Live)", so on the requested album these are the album's own;
// an Atmos, demo or remix edition of the album is another recording and is never excused.
const SETTING_LABELS = new Set(["live", "unplugged", "session", "acoustic"]);
// Notes that may or may not change the recording: only a very close length settles them.
const AMBIGUOUS = new Set(["version", "edit", "radio", "single", "extended", "mono", "stereo", "mix", "take", "reprise", "intro", "outro", "excerpt"]);

function noteWords(title, version) {
  const parts = String(title ?? "").replace(/\s*[([][^)\]]*[)\]]/gu, " ").split(/\s+[-–—]\s+/u);
  const suffix = [];
  while (parts.length > 1 && NOTE_SEGMENT.test(parts[parts.length - 1])) suffix.push(parts.pop());
  return words([...notes(title), version ?? "", ...suffix].join(" "));
}

export function labelsOf(text) {
  const found = new Set();
  for (const word of words(text)) if (CONTRADICTING.has(word)) found.add(CONTRADICTING.get(word));
  return found;
}

// Notes that say nothing about which recording it is. Anything else ("Alap", "Drut", "Drill Version") might.
const HARMLESS = new Set(["remaster", "remastered", "remastering", "deluxe", "explicit", "expanded", "edition", "anniversary", "bonus", "track", "digital", "original", "album", "version"]);
const onlyHarmless = (text) => words(text).every((word) => HARMLESS.has(word) || /^\d+$/u.test(word));

function ambiguousIn(text) {
  return words(text).some((word) => AMBIGUOUS.has(word));
}

function artistNames(value) {
  return words(value).filter((word) => !HONORIFICS.has(word) && word !== "the");
}

const COLLAB = /\s*(?:[,;/&+]|\b(?:and|with|feat|featuring|ft|vs)\b\.?)\s*/iu;

// A credit is the whole string and, when it lists several names ("Lata Mangeshkar & Mohammed Rafi"), each name in it.
const creditNames = (value) => {
  const text = String(value ?? "");
  return [text, ...text.split(COLLAB)].map(artistNames).filter((names) => names.length);
};

// The same name word for word: "Hungarian Pink Floyd Show" is not "Pink Floyd", whatever words they share.
const sameName = (left, right) =>
  left.length === right.length && left.every((word) => right.some((found) => sameWord(word, found))) && right.every((found) => left.some((word) => sameWord(word, found)));

export function namesArtist(requested, credits) {
  const [whole, ...parts] = creditNames(requested);
  if (!whole) return false;
  const have = (credits ?? []).flatMap(creditNames);
  // The request names one credited artist, or it lists several and every one of them is credited.
  return have.some((names) => sameName(whole, names)) || (parts.length > 1 && parts.every((part) => have.some((names) => sameName(part, names))));
}

function coverage(wantedWords, foundWords) {
  if (!wantedWords.length) return { share: 0, extra: foundWords.length };
  const hit = wantedWords.filter((word) => foundWords.some((found) => sameWord(word, found))).length;
  const extra = foundWords.filter((found) => !wantedWords.some((word) => sameWord(word, found))).length;
  return { share: hit / wantedWords.length, extra };
}

// The request's album and Tidal's are the same release when Tidal's carries every word of the request's: Tidal adds the artist and "(Live)" to long names.
const sameAlbum = (requested, found) => {
  const left = songWords(requested);
  const right = songWords(found);
  if (!left.length) return false;
  const { share, extra } = coverage(left, right);
  return share >= 1 && extra <= 4;
};

// The judge's own limits (aurral-native): a length gap over 10 s contradicts the track, and 2 s or less selects it.
export const LIMITS = Object.freeze({ maxGapSeconds: 10, closeSeconds: 3, longTrackSeconds: 240, lengthLedGapSeconds: 1 });

// The request under each title Aurral knows the recording by, its own first. Aurral sends the others when its own title is one
// a catalogue may not list, as a title in another script is.
const titled = (track) => [track, ...(track.titleAliases ?? []).slice(0, 2).map((title) => ({ ...track, title }))];

// One Tidal track against one request. `candidate`: { id, title, version, artists: [name], album, duration (seconds) }.
// Returns { ok, why } or { ok: true, score, how, gap }.
export function judge(track, candidate, config = {}) {
  const verdicts = titled(track).map((request) => judgeTitle(request, candidate, config));
  const accepted = verdicts.filter((verdict) => verdict.ok).sort((a, b) => b.score - a.score);
  // With no match, the last title's reason explains the most: the others are in a script Tidal does not use.
  return accepted[0] ?? verdicts.at(-1);
}

function judgeTitle(track, candidate, config) {
  const maxGap = Math.min(LIMITS.maxGapSeconds, Math.max(1, Number(config.maxGapSeconds) || LIMITS.maxGapSeconds));
  const requestWords = songWords(track.title);
  if (!requestWords.length) return { ok: false, why: "the track has no title" };
  if (!namesArtist(track.artist, candidate.artists)) return { ok: false, why: "another artist" };

  const album = candidate.album ?? "";
  const onRequestedAlbum = Boolean(track.album) && sameAlbum(track.album, album);
  const requested = new Set([...labelsOf(noteWords(track.title).join(" ")), ...labelsOf(track.album ?? "")]);
  // A live album's own tracks carry its "(Live)" without the title saying so; on the requested album that is not a different take.
  const albumLabels = labelsOf(album);
  const own = new Set([...labelsOf(noteWords(candidate.title, candidate.version).join(" ")), ...(onRequestedAlbum ? [] : albumLabels)]);
  for (const label of own) if (!requested.has(label) && !(onRequestedAlbum && albumLabels.has(label) && SETTING_LABELS.has(label))) return { ok: false, why: `it is a ${label} version` };
  for (const label of requested) if (!own.has(label) && !albumLabels.has(label)) return { ok: false, why: `it is not the ${label} version` };

  const found = songWords(candidate.title);
  let { share, extra } = coverage(requestWords, found);
  let how = "title";
  // Spotify writes a note as "Song - Note", Tidal as "Song (Note)" or in its own version field, so the song's own words differ although every
  // word agrees ("Solar Power - Spotify Singles" / "Solar Power (Spotify Singles)", found live 2026-12-07). Looked at only when the songs'
  // own words disagree, and after the version labels above, so a live, demo or remix take is still refused.
  if (share < 1) {
    const all = coverage(allWords(track.title), allWords(candidate.title, candidate.version));
    if (all.share >= 1 && all.extra <= 2) {
      share = 1;
      extra = all.extra;
      how = "title and notes";
    }
  }
  const wanted = Number(track.durationMs) > 0 ? track.durationMs / 1000 : null;
  const length = Number(candidate.duration) || 0;
  if (!length) return { ok: false, why: "the track has no length" };
  const ambiguousNote = ambiguousIn(noteWords(candidate.title, candidate.version).join(" ")) && !ambiguousIn(noteWords(track.title).join(" "));

  if (wanted == null) {
    if (!config.allowUnknownLength) return { ok: false, why: "the track has no length to compare" };
    // Nothing to tell two same-named recordings apart: only a title that is exactly the request's.
    const noted = !onlyHarmless(noteWords(candidate.title, candidate.version).join(" "));
    if (share < 1 || extra > 0 || noted || length < 30) return { ok: false, why: "the title does not settle which recording" };
    return { ok: true, score: 40 + (onRequestedAlbum ? 10 : 0), how: "title only", gap: null, unknownLength: true };
  }

  const gap = Math.abs(length - wanted);
  if (gap > maxGap) return { ok: false, why: `length differs by ${Math.round(gap)}s` };
  if (ambiguousNote && gap > 3) return { ok: false, why: "an edit or other version of another length" };
  if (share >= 1) return { ok: true, score: 100 - gap * 4 - extra * 3 - (how === "title" ? 0 : 2) + (onRequestedAlbum ? 10 : 0), how, gap };
  if (share >= 0.6 && gap <= LIMITS.closeSeconds) return { ok: true, score: 80 - gap * 4 - extra * 3 + (onRequestedAlbum ? 10 : 0), how: "close title and length", gap };
  // Tidal names many ragas by their bandish ("Khayal - Dayi Piya Bin Kaise Taroge"): a long piece of the same length is the same recording.
  const lengthLed = { minSeconds: LIMITS.longTrackSeconds, gapSeconds: LIMITS.lengthLedGapSeconds, ...config.lengthLed };
  if (wanted >= lengthLed.minSeconds && gap <= lengthLed.gapSeconds) return { ok: true, score: 70 - gap * 4 + (onRequestedAlbum ? 10 : 0), how: "length", gap };
  return { ok: false, why: "the title does not match" };
}

// Aurral's quality tiers, best first (lib/qualityTiers.ts). Tidal's words for them: LOSSLESS is 16-bit FLAC and the HIRES_LOSSLESS tag is hi-res FLAC.
// "HIGH" is not what it says: every HIGH track fetched through Tidarr on 2026-12-04 (3 of 3, old Hindi classical series) came down as HE-AAC at
// 96 kbps, in every Tidarr quality, which is below Aurral's lowest tier and worse than the yt-dlp copy. LOW and Atmos are no better.
export const TIERS = ["flac-hires", "flac-standard", "mp3-320", "m4a-320", "mp3-256", "m4a-256", "mp3-192", "m4a-192", "mp3-128", "m4a-128"];

// null when Tidal does not say, "too-low" for a quality below every tier.
export function tierOf(candidate) {
  const quality = String(candidate?.audioQuality ?? "").toUpperCase();
  const tags = (candidate?.tags ?? []).map((tag) => String(tag).toUpperCase());
  if (tags.includes("HIRES_LOSSLESS") || quality === "HI_RES_LOSSLESS" || quality === "HI_RES") return "flac-hires";
  if (quality === "LOSSLESS" || tags.includes("LOSSLESS")) return "flac-standard";
  if (quality === "HIGH" || quality === "LOW" || tags.includes("DOLBY_ATMOS")) return "too-low";
  return null;
}

const rank = (tier) => (TIERS.includes(tier) ? TIERS.indexOf(tier) : TIERS.length);

// A new file is wanted when Tidal's tier is usable and, for an upgrade, ranks above the file the user has. When Aurral does not know that
// file's tier, only a lossless copy is surely better.
function worthOffering(candidate, upgrade) {
  const tier = tierOf(candidate);
  if (tier === "too-low") return false;
  if (!upgrade) return true;
  if (!tier) return false;
  const have = upgrade.currentTier;
  return TIERS.includes(have) ? rank(tier) < rank(have) : rank(tier) <= rank("flac-standard");
}

// A stereo copy Tidal serves only as lossy AAC: below every tier, so it is offered only as a last resort, to a track with no file.
export const isLossy = (candidate) =>
  tierOf(candidate) === "too-low" && !(candidate?.tags ?? []).some((tag) => String(tag).toUpperCase() === "DOLBY_ATMOS");

// Every acceptable Tidal track for the request, best first. An unknown length is accepted only when one recording fits.
export function pickCandidates(track, candidates, config = {}) {
  const maxResults = Math.max(1, Math.min(10, Math.round(Number(config.maxResults) || 3)));
  const seen = new Set();
  const accepted = [];
  for (const candidate of candidates ?? []) {
    if (!candidate || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const verdict = judge(track, candidate, config);
    const lastResort = config.lossyLastResort === true && !config.upgrade && isLossy(candidate);
    if (verdict.ok && (lastResort || worthOffering(candidate, config.upgrade))) accepted.push({ candidate, ...verdict, lastResort });
  }
  if (accepted.some((entry) => !entry.lastResort)) accepted.splice(0, accepted.length, ...accepted.filter((entry) => !entry.lastResort));
  accepted.sort((a, b) => b.score - a.score || rank(tierOf(a.candidate)) - rank(tierOf(b.candidate)) || (b.candidate.popularity ?? 0) - (a.candidate.popularity ?? 0));
  if (accepted.length && accepted[0].unknownLength) {
    const first = accepted[0].candidate.duration;
    if (accepted.some((entry) => Math.abs(entry.candidate.duration - first) > LIMITS.maxGapSeconds)) return [];
  }
  return accepted.slice(0, maxResults);
}

// What to ask Tidal for: the song without its notes, with the artist. Tidal needs every word to match, so a rare spelling is no help in the query.
export function searchQueries(track) {
  return [...new Set(titled(track).flatMap(titleQueries))];
}

function titleQueries(track) {
  const song = withoutNotes(track.title).replace(/\s+/gu, " ").trim();
  const artist = String(track.artist ?? "")
    .split(/\s+/u)
    .filter((word) => !HONORIFICS.has(fold(word).replace(/\./gu, "")))
    .join(" ");
  return [...new Set([`${artist} ${song}`.trim(), song].filter(Boolean))];
}

// The last resort for a long title nothing was found under: the artist with its first words. Catalogues join two songs as
// "A and B" and spell the second differently, and Tidal answers nothing unless every word matches. The judge still decides.
export function shortQuery(request) {
  const track = titled(request).at(-1);
  const [full] = titleQueries(track);
  const song = withoutNotes(track.title).replace(/\s+/gu, " ").trim();
  const start = song.split(/\s+(?:and|&)\s+/iu)[0].split(" ").slice(0, 3).join(" ");
  if (!full || start === song) return null;
  return `${full.slice(0, full.length - song.length)}${start}`.trim();
}

// Why nothing was offered: how many tracks Tidal returned, how many are by this artist, and the closest of those with the judge's reason, so a
// miss explains itself in the log instead of reading "no suitable results" (the rejection counts Aurral prints are of what the plugin OFFERED).
export function explainMiss(track, candidates, config = {}) {
  const list = (candidates ?? []).filter(Boolean);
  const mine = list.filter((candidate) => namesArtist(track.artist, candidate.artists));
  if (!mine.length) return { returned: list.length, byArtist: 0, closest: null };
  const wants = titled(track).map((request) => songWords(request.title));
  const wantedSeconds = Number(track.durationMs) > 0 ? track.durationMs / 1000 : null;
  const scored = mine.map((candidate) => ({
    candidate,
    verdict: judge(track, candidate, config),
    share: Math.max(...wants.map((want) => coverage(want, songWords(candidate.title)).share)),
    gap: wantedSeconds == null ? 0 : Math.abs((Number(candidate.duration) || 0) - wantedSeconds),
  }));
  scored.sort((a, b) => b.share - a.share || a.gap - b.gap);
  const { candidate, verdict } = scored[0];
  const tier = tierOf(candidate);
  const why = !verdict.ok ? verdict.why : tier === "too-low" ? "Tidal has it only as lossy AAC" : "acceptable, but not wanted as an upgrade";
  return { returned: list.length, byArtist: mine.length, closest: { title: `${candidate.title}${candidate.version ? ` (${candidate.version})` : ""}`, album: candidate.album, seconds: Math.round(Number(candidate.duration) || 0), why } };
}
