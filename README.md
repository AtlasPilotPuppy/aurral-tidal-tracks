# Tidal (single tracks): an Aurral plugin

Gets a **single track** from Tidal, through your own [Tidarr](https://github.com/cstaelen/tidarr), when Aurral's album search did not
find it. Aurral's Tidal step works on whole albums; a track that Tidal files under another album, another spelling, or a deluxe edition
fell through to Soulseek or YouTube. This source searches Tidal for the track itself and downloads just that file, as FLAC.

It matches the **recording**, not the title:

| On Tidal | What the plugin does |
| --- | --- |
| `Driver 8 (Remastered 2006)`, `Harborcoat` 237 s for 234 s, `(Nothing But) Flowers [2005 Remaster]` | Same song: accepted |
| `Prove Yourself (Drill Version)` of the same length | Accepted only when the length agrees to 3 s |
| `Psycho Killer (Live)`, `(Demo)`, `(Alternate Version)`, `(Atmos Mix)`, a cover or tribute | Refused unless the request is that version (a live album's own tracks match a request for that album) |
| `Khayal - Dayi Piya Bin Kaise Taroge` for the MusicBrainz title `Yaman Kalyan`, same 1275 s | Accepted by length for a piece of 4 minutes or more, within 1 s |
| A track with no length | Refused by default; see the setting below |

Tested on 525 real tracks that had been fetched from Soulseek or YouTube: for 198 of them (38%) Tidal had the recording, and every one
agreed with the downloaded file's length (within 3 s for 173, within 12 s for the rest). Aurral's pre-download decision engine accepted or
sent to verification all of them, and rejected none. Its post-download check (`validateDownloadedTrackFile`) was run on a real file as well.

## Install
1. Aurral > Settings > Plugins > paste this repository's link, press Test, turn it on.
2. Settings: Tidarr's address and API key (the same ones Aurral's Tidarr connection uses) and where Aurral sees Tidarr's finished
   downloads (`/downloads` when Tidarr's `nzb_downloads` folder is mounted there, as in Aurral's own Tidarr setup).
3. Priority: asks for **15**, which puts it after Tidarr's album search (priority 10) and before Soulseek (20). A track request then
   goes through Tidarr's album route first, which can download whole albums that turn out not to hold the track. To search Tidal for the
   single track first, give the plugin a priority **lower than every album source's** (for example 5): Aurral then asks it before it
   tries the track's release. An installed plugin keeps its stored priority, so change it on the plugin's page.

## Settings
- **Tidarr address**, **Tidarr API key**, **Tidarr's finished downloads** (`/downloads`), **Quality** (`max`, `high`, `normal`, `low`).
- **Length tolerance**: how far Tidal's length may differ, 1 to 10 s (Aurral refuses more than 10 anyway).
- **Offer a track whose length is not known** (off): with no length, two recordings with one name cannot be told apart (the ragas
  `Raga Marwa [Alap]` at 98 s and `Raga Marwa` at 19 minutes). When on, a track is offered only if its title matches exactly, carries no
  note, and exactly one recording on Tidal fits. Aurral then sends it to review.
- **Results offered per track**: 1 to 10 (3).

## Be aware
- Needs a Tidarr signed in to a Tidal account; downloads use that account.
- A download is queued in Tidarr, polled by Aurral every 15 s, then copied and tagged with the requested title, artist and album
  (`ffmpeg -c copy`, no re-encode); the real Tidal id stays in the file's comment. Tidarr's own copy is removed afterwards.
- When Aurral knows the recording by other titles, such as the English title of a track listed in another script, the plugin searches
  and matches on those too (needs an Aurral that sends them).
- The plugin vouches for the match and offers Aurral the requested title word for word; Aurral still compares the length and checks the
  file, and refuses a track whose length differs by more than 10 s.
- Tidarr downloads one item at a time, in the order saved (about 8 tracks a minute), so a big import is a queue an hour or more deep and a
  track waiting in it is normal. The plugin reads Tidarr's whole queue list (Tidarr pages it and shows ONE item unless asked for more, so
  it asks for up to 1000, sharing one request between all polls for 3 seconds), waits for as long as Tidarr lists the track as waiting or
  downloading, fails it at once if Tidarr reports an error, and gives up on a listed track only after 6 hours. A track Tidarr no longer
  lists and that left no file is given up on after 15 minutes. A file Tidarr no longer lists is handed over only once its size has
  stopped changing. (Versions up to 0.2.2 read only the first item and gave up on every track that had waited 15 minutes.)
- When no Tidal track is offered the plugin logs one line saying how many tracks Tidal returned, how many are by the artist, and why the
  closest one was refused (another length, a live version, only lossy AAC), so a miss can be checked against Tidal.
- A note Spotify writes after a dash (`Solar Power - Spotify Singles`) and the same note Tidal writes in brackets or in its version
  field (`Solar Power (Spotify Singles)`) are the same title, and a film named after a dash (`Hearts On Fire - From the film "Rocky IV"`)
  is a note that is left out of the Tidal search and the title comparison. Live, demo, remix and other version labels, the artist and
  the length are still checked first.
- Tidal's file carries its own album's track and disc numbers. They are replaced by the requested ones (or removed when the request has
  none), because under the requested album's name they would read as another track of it and Aurral would refuse the file.
- A Tidal search that cannot run (Tidarr down, key refused) is reported on the plugin's page, not as "nothing found".
- Only lossless Tidal files are offered. Tidal labels some old recordings (many Hindi classical series) `HIGH`, but through Tidarr every
  one fetched (3 of 3, at any Tidarr quality) arrived as HE-AAC at 96 kbps, below Aurral's lowest quality tier, so `HIGH`, `LOW` and Dolby
  Atmos copies are never offered, with one exception: with **Take Tidal's lossy copy when nothing else has the track** turned on, a
  `HIGH` or `LOW` stereo copy is offered as a last resort to a track that has no file. An Aurral that supports this keeps it aside and
  downloads it only when no source has a better one; do not turn it on with an Aurral that does not.
- The plugin supplies quality upgrades: it offers a track only when it ranks above the file the user has (an MP3 320 or a 128 kbps AAC
  becomes FLAC; a standard FLAC becomes a hi-res FLAC). When Aurral does not know the current file's quality, only a lossless copy is offered.
- A credit must be the requested artist and nothing else: a tribute act or a cover band whose name contains the artist's is another artist.

## Tests
`node --test tests/*.test.mjs`. `scripts/replay.mjs <history.json>` scores the matcher against files you have already downloaded.
