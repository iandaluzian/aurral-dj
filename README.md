# DJ for Aurral

_[Version française](README.fr.md)_

DJ plays short blocks of songs that fit together: a song you know, then mostly new ones, then a familiar name. Each session has 5 blocks of 5 songs, and each block says why it was picked. It works like Spotify's DJ, without the voice.

Nothing is downloaded. Songs you don't own play as Aurral previews, in full when Aurral can find them on YouTube. DJ checks the first songs of a session before adding them, and replaces the ones that would only play as a short clip. It doesn't check them all: too many searches at once make YouTube refuse your server.

## What you need

- Aurral 3.5.2 or newer, running in Docker, with an admin account
- Optional but recommended: your Spotify history (step 2)

The commands assume your container is called `aurral`. Check with `docker ps`.

## 1. Install

1. In Aurral, open **Settings > Plugins** (under **Server**, not **My plugins**) and select **Install from link**.
2. Paste `https://github.com/iandaluzian/aurral-dj`, select **Check**, then install.
3. Open **DJ**, turn it on and press **Test**. It should say "connected" for Deezer, ListenBrainz and ReccoBeats. Only Deezer is required.

## 2. Add your Spotify history

Without it, DJ only knows what you've played in Aurral. You can still type an artist or a genre.

1. On <https://www.spotify.com/account/privacy>, request **Extended streaming history**. Spotify emails it to you, which can take up to 30 days. The smaller **Account data** export arrives sooner, covers the last year, and works too.
2. Unzip what Spotify sends. You need the folder with the `Streaming_History_Audio_….json` files (or `StreamingHistory_music_….json` for the smaller export).
3. Run this, replacing `NAME` with your Aurral username and the path with your own folder:

```bash
docker exec aurral mkdir -p /config/plugin-data/aurral-dj/spotify/NAME
docker cp "Spotify Extended Streaming History" aurral:/config/plugin-data/aurral-dj/spotify/NAME/
docker restart aurral
```

The restart gives Aurral the right to read the files. The DJ page then says how many files it found. If you also have `YourLibrary.json` (from **Account data**), copy it to the same place so DJ knows your liked songs.

Each Aurral user has their own folder, so several people can use DJ on one server.

## 3. Play

Open **Library > DJ** and press **Start**. DJ opens a playlist: press play there. DJ turns shuffle off, so the blocks stay in order.

- **Artist, genre or mood**: leave it empty for a surprise, or type `Steely Dan` or `reggae`.
- **New music**: how much you want to discover.
- **Next block**: jump to the first song of the next block.
- **Change direction**: calmer, livelier, more familiar, or something else. DJ makes a new playlist: press play on it.
- **Once more**: a find you listened to comes back in a later session, after 5 days, then 14, then 30.
- **Quick starts**: an artist you're playing now, a past year, or nearly all new, in one press.
- **Past sessions**: your last 10 sessions. **Save block** keeps a block as a normal playlist, without downloading anything.
- **More like this** / **Never this artist** / **Bad mix**: on each block. Songs of a bad mix, and songs you skip early, stay away for 60 days. A song you know well needs two skips. The reasons "Too familiar" and "Too much I don't know" change how much new music comes next.
- **Playback**: how many recent songs played in full. **Check playback** tests 24 songs and explains what went wrong.

A new session replaces the previous DJ playlist, unless you renamed it or added people to it. Rename it to keep it.

## Privacy

Your Spotify files stay on your server. DJ sends only artist names, song titles and what you type to Deezer's public search, and only artist names and titles of popular songs to ListenBrainz, to learn which songs people play together. ReccoBeats only gets public song codes (ISRC), to give their tempo, key and energy. None of them is told when or how often you play something. To check that songs play in full, DJ also asks Aurral to look up to 10 songs per session on YouTube (24 for **Check playback**), so YouTube sees those artist names and titles, and your server's address. What you skip and what plays in full is only kept on your server. Spotify's files also contain your IP addresses; DJ never uses them.

## If something goes wrong

| Problem                                | Fix                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Aurral can't install from the link     | Aurral's container must be able to reach `github.com`.                                                                                                                                                                               |
| "Not added" under your Spotify history | The folder name must match your Aurral username exactly.                                                                                                                                                                             |
| Only short clips play                  | In Aurral, check that yt-dlp is on in **Settings > Downloads**. Then open DJ and press **Check playback**. If most songs are refused or slow, YouTube is limiting your server or its VPN: wait 15 minutes, then try another network. |
| Next block does nothing                | Start the DJ playlist first. In **Settings > Plugins > DJ**, DJ must be allowed to control playback.                                                                                                                                 |
| "Couldn't reach Deezer"                | Aurral's container has no internet access, or a VPN or firewall blocks `api.deezer.com`.                                                                                                                                             |

Aurral looks for updates once a day and offers them in **Settings > Plugins**. To remove DJ, use **Remove** on its page in **Settings > Plugins**; this also deletes the Spotify files you copied.

## License

[MIT](LICENSE). This is a personal, non-commercial project, not affiliated with Spotify, Deezer or Aurral. Their names belong to their owners. Recommendations come from Deezer's public API, whose terms apply to your use.
