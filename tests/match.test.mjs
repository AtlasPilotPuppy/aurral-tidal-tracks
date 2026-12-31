import test from "node:test";
import assert from "node:assert/strict";
import { judge, pickCandidates, searchQueries, labelsOf, tierOf, explainMiss } from "../match.js";

const tidal = (id, title, artists, album, duration, extra = {}) => ({ id, title, artists: [].concat(artists), album, duration, ...extra });
const ask = (artist, title, album, seconds) => ({ artist, title, album, durationMs: seconds == null ? null : seconds * 1000 });

// Real cases. Each line names what it came from in the 2026-12 Tidal review.

test("a remaster note in Tidal's title is not a different recording (Driver 8 (Remastered 2006))", () => {
  const verdict = judge(ask("R.E.M.", "Driver 8", "Fables of the Reconstruction", 204), tidal(1, "Driver 8", "R.E.M.", "Driver 8", 203.8, { version: "Remastered 2006" }));
  assert.equal(verdict.ok, true, verdict.why);
});

test("a title note and a small length drift are accepted when the song is the same (Harborcoat 234 -> 237 s)", () => {
  assert.equal(judge(ask("R.E.M.", "Harborcoat", "Reckoning", 234), tidal(2, "Harborcoat", "R.E.M.", "Reckoning", 237)).ok, true);
  assert.equal(judge(ask("Talking Heads", "(Nothing but) Flowers", "Naked", 334), tidal(3, "(Nothing But) Flowers", "Talking Heads", "Naked", 332, { version: "2005 Remaster" })).ok, true);
});

test("a named version is accepted only when the length agrees (Prove Yourself (Drill Version) 153 s)", () => {
  assert.equal(judge(ask("Radiohead", "Prove Yourself", "Drill", 153), tidal(4, "Prove Yourself", "Radiohead", "Drill EP", 153, { version: "Drill Version" })).ok, true);
  const far = judge(ask("Radiohead", "Prove Yourself", "Pablo Honey", 153), tidal(5, "Prove Yourself", "Radiohead", "Drill EP", 160, { version: "Drill Version" }));
  assert.equal(far.ok, false);
});

test("a live, demo, alternate or Atmos take is not the studio recording", () => {
  const studio = ask("Talking Heads", "Psycho Killer", "Talking Heads: 77", 261);
  assert.match(judge(studio, tidal(6, "Psycho Killer (Live)", "Talking Heads", "Stop Making Sense (Live)", 265)).why, /live/);
  assert.match(judge(ask("Talking Heads", "Warning Sign", "More Songs About Buildings and Food", 303), tidal(7, "Warning Sign (September 1975 Demo)", "Talking Heads", "Tentative Decisions: Demos & Outtakes", 293)).why, /demo/);
  assert.match(judge(ask("Talking Heads", "Life During Wartime", "Fear of Music", 251), tidal(8, "Life During Wartime (Alternate Version)", "Talking Heads", "Fear of Music (Deluxe Version)", 249)).why, /alternate/);
  assert.match(judge(ask("Talking Heads", "Burning Down the House", "Speaking in Tongues", 243), tidal(9, "Burning Down the House (Atmos Mix)", "Talking Heads", "Speaking in Tongues (Atmos Mix)", 243)).why, /atmos/);
});

test("a live album's own tracks match a request for that album, and a studio single does not fill a live album (Little America (live))", () => {
  const onAlbum = judge(ask("Talking Heads", "Psycho Killer", "Stop Making Sense", 265), tidal(10, "Psycho Killer (Live)", "Talking Heads", "Stop Making Sense (Live)", 265));
  assert.equal(onAlbum.ok, true, onAlbum.why);
  const studioForLive = judge(ask("R.E.M.", "Radio Free Europe", "Little America (live)", 224), tidal(11, "Radio Free Europe", "R.E.M.", "Radio Free Europe (Original Hib-Tone Single)", 228));
  assert.equal(studioForLive.ok, false);
  assert.match(studioForLive.why, /live/);
});

test("a cover, tribute or another artist is refused (Kid A tribute albums)", () => {
  assert.match(judge(ask("Radiohead", "Idioteque", "Kid A", 309), tidal(12, "Idioteque", "Vitamin String Quartet", "Strung Out on Kid A", 309)).why, /artist/);
  assert.equal(judge(ask("Radiohead", "Creep", "Pablo Honey", 238), tidal(13, "Creep (Radiohead Cover)", "Ashly Thorn", "Creep Radiohead Cover", 238)).ok, false);
});

test("an act whose name only contains the artist's is another artist (Hungarian Pink Floyd Show, found live 2026-12-04)", () => {
  const request = ask("Pink Floyd", "High Hopes", "The Division Bell", 512);
  assert.equal(judge(request, tidal(30, "High Hopes", "Pink Floyd", "The Division Bell", 511)).ok, true);
  const tribute = judge(request, tidal(31, "High Hopes", "Hungarian Pink Floyd Show", "On The Turning Away 2012", 512));
  assert.equal(tribute.ok, false);
  assert.match(tribute.why, /artist/);
  assert.equal(judge(request, tidal(32, "High Hopes", ["Pink Floyd Tribute Orchestra"], "Symphonic Floyd", 512)).ok, false);
});

test("a credit that lists several names, and a request that does, still name the artist", () => {
  const solo = ask("Lata Mangeshkar", "Lag Ja Gale", "Woh Kaun Thi", 270);
  assert.equal(judge(solo, tidal(33, "Lag Ja Gale", "Lata Mangeshkar & Mohammed Rafi", "Woh Kaun Thi", 270)).ok, true);
  const duet = ask("Lata Mangeshkar & Mohammed Rafi", "Lag Ja Gale", "Woh Kaun Thi", 270);
  assert.equal(judge(duet, tidal(34, "Lag Ja Gale", ["Lata Mangeshkar", "Mohammed Rafi"], "Woh Kaun Thi", 270)).ok, true);
  assert.equal(judge(duet, tidal(35, "Lag Ja Gale", "Asha Bhosle", "Woh Kaun Thi", 270)).ok, false);
  assert.equal(judge(ask("The Beatles", "Help!", "Help!", 138), tidal(36, "Help!", "Beatles", "Help!", 138)).ok, true);
  assert.equal(judge(ask("Simon & Garfunkel", "The Boxer", "Bridge over Troubled Water", 308), tidal(37, "The Boxer", "Simon & Garfunkel", "Bridge over Troubled Water", 308)).ok, true);
});

test("an honorific or spelling variant of the artist still names the artist (Pandit / Pt. Bhimsen Joshi)", () => {
  for (const credit of ["Pandit Bhimsen Joshi", "Pt. Bhimsen Joshi", "Bhimsen Joshi"]) {
    assert.equal(judge(ask("Bhimsen Joshi", "Raga Yaman", "x", 600), tidal(14, "Raga Yaman", credit, "x", 600)).ok, true, credit);
  }
});

test("a long piece named differently on Tidal is the same recording when the length is the same (Yaman Kalyan 1275 s)", () => {
  const request = ask("Bhimsen Joshi", "Yaman Kalyan", "A Rare Treat", 1275);
  const named = tidal(15, "Khayal - Dayi Piya Bin Kaise Taroge - Pt Bhimsen Joshi", "Pt. Bhimsen Joshi", "A Rare Treat", 1275);
  const verdict = judge(request, named);
  assert.equal(verdict.ok, true, verdict.why);
  assert.equal(verdict.how, "length");
  assert.equal(judge(request, tidal(16, "Khayal - Dayi Piya Bin Kaise Taroge - Pt Bhimsen Joshi", "Pt. Bhimsen Joshi", "A Rare Treat", 1280)).ok, false);
  // A short pop song is not matched on length alone: 3-minute songs by one artist coincide.
  assert.equal(judge(ask("Talking Heads", "Stay Hungry", "More Songs", 217), tidal(17, "Wild Wild Life", "Talking Heads", "True Stories", 218)).ok, false);
});

test("a title that names a raga differently is matched by sound (Marwa / Marva, Raga dropped)", () => {
  assert.equal(judge(ask("Bhimsen Joshi", "Raga Marwa", "x", 338), tidal(18, "Raga - Marva", "Pt. Bhimsen Joshi", "x", 338)).ok, true);
});

test("an unknown length is refused by default, and with the setting only an exact title that fits one recording is offered (Raga Marwa Shri)", () => {
  const request = ask("Bhimsen Joshi", "Raga Marwa Shri, Raga Marwa", "Sangeet Amrit", null);
  const marwa = [
    tidal(20, "Raga Marwa [Alap]", "Pandit Bhimsen Joshi", "Unsung, Vol. 3", 98),
    tidal(21, "Raga - Marwa - Guru Bin Gyan", "Pt. Bhimsen Joshi", "Unsung Raga's", 1128),
    tidal(22, "Tarana(Raga - Marwa)", "Pt. Bhimsen Joshi", "Raga Fast Track", 338),
  ];
  assert.deepEqual(pickCandidates(request, marwa, {}), []);
  assert.deepEqual(pickCandidates(request, marwa, { allowUnknownLength: true }), []);
  const exact = ask("Bhimsen Joshi", "Raga Marwa", "Sangeet Amrit", null);
  assert.deepEqual(pickCandidates(exact, marwa, { allowUnknownLength: true }), [], "two Marwa recordings of different lengths: nothing settles which");
  const single = [tidal(23, "Raga Marwa", "Pt. Bhimsen Joshi", "x", 1128)];
  assert.equal(pickCandidates(exact, single, { allowUnknownLength: true })[0].candidate.id, 23);
});

test("candidates are ranked by length first and only the best few are offered", () => {
  const request = ask("Radiohead", "Creep", "Pablo Honey", 238);
  const list = [1, 2, 3, 4, 5].map((n) => tidal(100 + n, "Creep", "Radiohead", `Album ${n}`, 238 + n));
  const picked = pickCandidates(request, list, { maxResults: 2 });
  assert.deepEqual(picked.map((entry) => entry.candidate.id), [101, 102]);
});

test("the search is made from the song and the artist without their notes", () => {
  assert.deepEqual(searchQueries({ artist: "Pandit Bhimsen Joshi", title: "Raga Marwa (Alap) - Remastered 2006" }), ["Bhimsen Joshi Raga Marwa", "Raga Marwa"]);
  assert.deepEqual(searchQueries({ artist: "R.E.M.", title: "Driver 8" }), ["R.E.M. Driver 8", "Driver 8"]);
});

test("version words that change the recording are found in any note", () => {
  assert.deepEqual([...labelsOf("Live at the Olympia (Demo) acoustic")].sort(), ["acoustic", "demo", "live"]);
  assert.deepEqual([...labelsOf("Remastered 2006 Deluxe Explicit")], []);
});

// Quality. Tidal labels some old Hindi recordings "HIGH", and every one fetched through Tidarr (3 of 3) was HE-AAC at 96 kbps.
const withQuality = (id, audioQuality, tags = [], extra = {}) => tidal(id, "Raga Bilawal", "Bhimsen Joshi", "Raga By Sunrise", 909, { audioQuality, tags, ...extra });

test("Tidal's quality words are Aurral's tiers, and HIGH, LOW and Atmos are below all of them", () => {
  assert.equal(tierOf(withQuality(1, "LOSSLESS", ["LOSSLESS"])), "flac-standard");
  assert.equal(tierOf(withQuality(2, "LOSSLESS", ["LOSSLESS", "HIRES_LOSSLESS"])), "flac-hires");
  for (const [quality, tags] of [["HIGH", []], ["LOW", []], ["LOW", ["DOLBY_ATMOS"]]]) assert.equal(tierOf(withQuality(3, quality, tags)), "too-low", quality);
  assert.equal(tierOf(tidal(6, "x", "y", "z", 100)), null, "no quality given: unknown");
});

test("an upgrade is offered only when the Tidal track ranks above the file the user has (Raga Bilawal is AAC-only on Tidal: no upgrade of an mp3-320)", () => {
  const request = ask("Bhimsen Joshi", "Raga Bilawal", "Raga By Sunrise", 908);
  const aac = withQuality(10, "HIGH");
  const lossless = withQuality(11, "LOSSLESS", ["LOSSLESS"]);
  const hires = withQuality(12, "LOSSLESS", ["LOSSLESS", "HIRES_LOSSLESS"]);
  const offered = (current, ...list) => pickCandidates(request, list, { upgrade: { currentTier: current } }).map((entry) => entry.candidate.id);
  assert.deepEqual(offered("mp3-320", aac), []);
  assert.deepEqual(offered("m4a-128", aac), [], "a 96 kbps stream is not an upgrade of anything");
  assert.deepEqual(offered("mp3-320", aac, lossless), [11]);
  assert.deepEqual(offered("m4a-128", lossless), [11]);
  assert.deepEqual(offered("flac-standard", lossless), []);
  assert.deepEqual(offered("flac-standard", lossless, hires), [12]);
  assert.deepEqual(offered("flac-hires", lossless, hires), []);
  assert.deepEqual(offered(null, aac), []);
  assert.deepEqual(offered(null, aac, lossless), [11], "an unknown file is upgraded by a lossless copy");
});

test("a request that is not an upgrade never takes an unusable quality, and a track whose quality Tidal does not say is as before", () => {
  const request = ask("Bhimsen Joshi", "Raga Bilawal", "Raga By Sunrise", 908);
  const ids = (list) => pickCandidates(request, list, {}).map((entry) => entry.candidate.id);
  assert.deepEqual(ids([withQuality(20, "HIGH")]), []);
  assert.deepEqual(ids([withQuality(21, "LOW")]), []);
  assert.deepEqual(ids([withQuality(22, "LOW", ["DOLBY_ATMOS"])]), []);
  assert.deepEqual(ids([withQuality(24, "LOSSLESS", ["LOSSLESS"])]), [24]);
  assert.deepEqual(ids([tidal(23, "Raga Bilawal", "Bhimsen Joshi", "Raga By Sunrise", 909)]), [23]);
});

test("of two copies of one recording the better quality comes first", () => {
  const request = ask("Talking Heads", "Psycho Killer", "Talking Heads: 77", 261);
  const copy = (id, audioQuality, tags) => tidal(id, "Psycho Killer", "Talking Heads", "Talking Heads: 77", 261, { audioQuality, tags, popularity: id === 31 ? 99 : 1 });
  const order = pickCandidates(request, [copy(31, "LOSSLESS", ["LOSSLESS"]), copy(32, "LOSSLESS", ["LOSSLESS", "HIRES_LOSSLESS"])], {}).map((entry) => entry.candidate.id);
  assert.deepEqual(order, [32, 31]);
});

// Found live 2026-12-07 in a Spotify import: Spotify writes a version note as "Song - Note", Tidal as "Song (Note)" or in its own version field.
test("a note Spotify writes after a dash is the same note Tidal writes in brackets or in its version field (Solar Power - Spotify Singles, Sunflower)", () => {
  const glass = ask("Glass Animals", "Solar Power - Spotify Singles", "Spotify Singles", 173.889);
  const byField = judge(glass, tidal(40, "Solar Power", "Glass Animals", "Happy Vibes 2023", 174, { version: "Spotify Singles" }));
  assert.equal(byField.ok, true, byField.why);
  assert.equal(byField.how, "title and notes");
  assert.equal(judge(glass, tidal(41, "Solar Power (Spotify Singles)", "Glass Animals", "Happy Vibes 2023", 174)).ok, true);
  const sunflower = ask("Post Malone", "Sunflower - Spider-Man: Into the Spider-Verse", "Spider-Man: Into the Spider-Verse", 157);
  assert.equal(judge(sunflower, tidal(42, "Sunflower (Spider-Man: Into the Spider-Verse)", ["Post Malone", "Swae Lee"], "Spider-Man: Into the Spider-Verse (Deluxe Edition)", 158)).ok, true);
});

test("the dash-note rule admits nothing the labels, the length or the artist refuse (Praise You 228 s, STS9 live, a live take, the plain album track)", () => {
  const glass = ask("Glass Animals", "Solar Power - Spotify Singles", "Spotify Singles", 174);
  // The plain studio track is another recording than the Spotify Singles take: the note is missing on Tidal's side.
  assert.equal(judge(glass, tidal(43, "Solar Power", "Glass Animals", "Dreamland", 174)).ok, false);
  assert.equal(judge(glass, tidal(44, "Solar Power (Spotify Singles) - Live", "Glass Animals", "Happy Vibes 2023", 174)).ok, false, "a live take stays refused");
  assert.match(judge(glass, tidal(45, "Solar Power", "Lorde", "Solar Power", 174, { version: "Spotify Singles" })).why, /artist/);
  // The edit Spotify has is 228 s; Tidal's album versions are 323 s and 380 s.
  const praise = ask("Fatboy Slim", "Praise You", "The Greatest Hits: Why Try Harder", 227.973);
  assert.match(judge(praise, tidal(46, "Praise You", "Fatboy Slim", "You've Come A Long Way Baby", 323)).why, /length differs/);
  // Spotify's 8:13 live take is not the 5:01 studio track of the same name.
  const sts9 = ask("STS9", "ReEmergence (Aspen - 02.14.15)", "STS9 2.0 - VOL. I", 493.707);
  assert.equal(judge(sts9, tidal(47, "ReEmergence", "STS9", "Artifact", 301)).ok, false);
});

test("a miss says what Tidal had and why the closest track was refused", () => {
  const praise = ask("Fatboy Slim", "Praise You", "The Greatest Hits: Why Try Harder", 227.973);
  const miss = explainMiss(praise, [
    tidal(46, "Praise You", "Fatboy Slim", "You've Come A Long Way Baby", 323),
    tidal(48, "Praise You (Purple Disco Machine Remix)", "Fatboy Slim", "Defected", 397),
    tidal(49, "Praising You", "Rita Ora", "You & I", 165),
  ]);
  assert.deepEqual([miss.returned, miss.byArtist, miss.closest.title, miss.closest.seconds], [3, 2, "Praise You", 323]);
  assert.match(miss.closest.why, /length differs by 95s/);
  assert.deepEqual(explainMiss(praise, [tidal(49, "Praising You", "Rita Ora", "You & I", 165)]), { returned: 1, byArtist: 0, closest: null });
  const lossy = explainMiss(ask("Union Jack", "Two Full Moons & A Trout - 14\" Mix", "x", 477.4), [tidal(50, "Two Full Moons & A Trout (14\" Mix)", "Union Jack", "There Will Be No Armageddon", 477, { audioQuality: "HIGH" })]);
  assert.equal(lossy.closest.why, "Tidal has it only as lossy AAC");
});

// Found live 2026-12-07 from the plugin's own miss log: Spotify names the film after a dash; left in the query Tidal returned only karaoke covers.
test("a film named after a dash is a note: it is left out of the search and out of the title (Hearts On Fire - From the film \"Rocky IV\")", () => {
  const hearts = { artist: "John Cafferty", title: "Hearts On Fire - From the film \"Rocky IV\"", album: "Rocky IV", durationMs: 246000 };
  assert.deepEqual(searchQueries(hearts), ["John Cafferty Hearts On Fire", "Hearts On Fire"]);
  assert.deepEqual(searchQueries({ artist: "Paul Engemann", title: "Scarface (Push It To The Limit) - From \"Scarface\" Soundtrack" }), ["Paul Engemann Scarface", "Scarface"]);
  assert.equal(judge(hearts, tidal(60, "Hearts On Fire", "John Cafferty", "Rocky IV", 253)).ok, true);
  const living = ask("James Brown", "Living in America - From \"Rocky IV\" Soundtrack", "Rocky IV", 282);
  assert.equal(judge(living, tidal(61, "Living in America", "James Brown", "Rocky IV", 283)).ok, true);
  // Still not another recording: a karaoke cover, a different artist, a length that does not fit.
  assert.equal(judge(hearts, tidal(62, "Hearts On Fire (From \"Rocky IV\") [Karaoke Version]", "Backing Business", "Pristine Karaoke", 255)).ok, false);
  assert.equal(judge(ask("Paul Engemann", "Scarface (Push It To The Limit) - From \"Scarface\" Soundtrack", "x", 191), tidal(63, "Scarface (Push It To The Limit)", "Paul Engemann", "Scarface Soundtrack", 178)).ok, false);
  // A dash inside a title is not a note: every word of it stays in the search.
  assert.deepEqual(searchQueries({ artist: "Bhimsen Joshi", title: "Raga - Marwa - Guru Bin Gyan" }), ["Bhimsen Joshi Raga Marwa Guru Bin Gyan", "Raga Marwa Guru Bin Gyan"]);
});

// The title in the request's own script is one Tidal does not list; Aurral sends the recording's other titles with it.
test("a track is searched and matched under its other titles (मेरी यादमें / Meri Yaad Mein, 182 s)", () => {
  const request = { ...ask("Talat Mahmood", "मेरी यादमें तुम न आंसु बहाना", null, 182), titleAliases: ["Meri Yaad Mein Tum Na Ansoo Bahana"] };
  assert.ok(searchQueries(request).includes("Talat Mahmood Meri Yaad Mein Tum Na Ansoo Bahana"));
  const [picked] = pickCandidates(request, [tidal(78598518, "Meri Yaad Mein Tum Na Ansoo Bahana", "Talat Mahmood", "Madhosh", 181, { audioQuality: "LOSSLESS" })]);
  assert.equal(picked?.how, "title");
  assert.equal(picked.candidate.id, 78598518);
});
