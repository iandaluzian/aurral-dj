# DJ for Aurral

*[Version française](README.fr.md)*

DJ plays short blocks of songs that fit together: a song you know, then mostly new ones, then a familiar name. Each session has 12 blocks of 5 songs, and each block says why it was picked. It works like Spotify's DJ, without the voice.

Nothing is downloaded. Songs you don't own play as Aurral previews: short clips or full songs, depending on your Aurral settings.

## What you need

- Aurral 3.5.2 or newer, running in Docker, with an admin account
- Optional but recommended: your Spotify history (step 2)

The commands assume your container is called `aurral`. Check with `docker ps`.

## 1. Install

1. In Aurral, open **Settings > Plugins** (under **Server**, not **My plugins**) and select **Install from link**.
2. Paste `https://github.com/iandaluzian/aurral-dj`, select **Check**, then install.
3. Open **DJ**, turn it on and press **Test**. It should say "Connected to Deezer".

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

Open **Library > DJ** and press **Start**. DJ opens a playlist: press play there, and don't use shuffle, or the blocks get mixed up.

- **Artist, genre or mood**: leave it empty for a surprise, or type `Steely Dan` or `reggae`.
- **New music**: how much you want to discover.
- **More like this** / **Never this artist**: on each block.

A new session replaces the previous DJ playlist, so save the songs you like first.

## Privacy

Your Spotify files stay on your server. DJ sends only artist names, song titles and what you type to Deezer's public search. Spotify's files also contain your IP addresses; DJ never uses them.

## If something goes wrong

| Problem | Fix |
|---|---|
| Aurral can't install from the link | Aurral's container must be able to reach `github.com`. |
| "Not added" under your Spotify history | The folder name must match your Aurral username exactly. |
| Only short clips play | That depends on Aurral's own preview settings, not on DJ. |
| "Couldn't reach Deezer" | Aurral's container has no internet access, or a VPN or firewall blocks `api.deezer.com`. |

Aurral looks for updates once a day and offers them in **Settings > Plugins**. To remove DJ, use **Remove** on its page in **Settings > Plugins**; this also deletes the Spotify files you copied.

## License

[MIT](LICENSE). This is a personal, non-commercial project, not affiliated with Spotify, Deezer or Aurral. Their names belong to their owners. Recommendations come from Deezer's public API, whose terms apply to your use.
