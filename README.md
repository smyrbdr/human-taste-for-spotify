# Human Taste for Spotify

A browser-only playlist recommender that learns your taste from your own ratings.

You rate the tracks of one of your playlists (1–10, "how well does this fit the list"), tag *why* in your own words ("too rhythmic", "feels like midnight", "great sound"), and the tool builds a taste profile for that playlist. Each round it proposes new tracks, verifies them on Spotify, ranks them, and writes the ones you pick to a playlist. Your ratings of the proposals feed the next round.

This is the successor of my 2022 notebooks, [make-your-own-Spotify-playlist-of-playlist-recommendations](https://github.com/smyrbdr/make-your-own-Spotify-playlist-of-playlist-recommendations). Those relied on Spotify's `recommendations` and `audio-features` endpoints, which are no longer available to new or development-mode apps. The core idea is kept: the user's ratings decide which tracks act as seeds and how much weight they get.

## How it works

1. **Rate** – score each track for fit and add reason tags or a short note.
2. **Taste profile** – Claude (through a chat or the API) turns ratings and reasons into a short written profile. You can edit it; recommendations follow this text.
3. **Candidates** – higher-rated tracks act as seeds and get proportionally more candidates. Sources: Claude, and optionally Last.fm similar tracks. About 15% are "exploration" picks.
4. **Verification** – every candidate must be found on Spotify, otherwise it is dropped.
5. **Ranking** – two scores are combined with an adjustable weight:
   - Claude's expected rating against the profile,
   - a small kNN model trained on your ratings. Its features are Claude-estimated descriptors (energy, tempo, night feel, melancholy, guitar solo, rhythm, groove, acoustic, vocal, jazz), a stand-in for the retired audio features, plus Last.fm tags as tf-idf when a Last.fm key is set. Leave-one-out error is shown next to a constant baseline.
6. **Listen** – queue a single candidate or the whole unrated round straight into your active Spotify player, listen there, rate here.
7. **Write** – picked tracks go to a new private playlist or to the end of the source playlist, only after you confirm. Optionally:
   - ordered by *flow*, so energy, tempo and mood change smoothly from track to track,
   - with a short taste-profile summary as the playlist description,
   - with a generated cover: one band per track, height from energy, colour from night feel and solo weight.

Optional filters skip tracks that are already in your Liked Songs, recently played or among your top tracks. These are used only as filters, never as a taste signal, which matters if you share your account.

## Setup

1. Create an app at [developer.spotify.com](https://developer.spotify.com/dashboard) (Web API). Development mode requires the app owner to have Spotify Premium and allows up to five authorised users.
2. In the app settings add the redirect URI shown on the setup screen, e.g. `https://<user>.github.io/human-taste-for-spotify/`.
3. Open the page, enter the app's **Client ID** (not secret; login uses PKCE in the browser, no client secret is needed).
4. Choose how to reach Claude:
   - **Copy and paste (default, no API key):** at each Claude step the app shows a ready prompt; paste it into a normal Claude chat and paste the answer back. A round takes about four pastes.
   - **API key:** enter a key from [console.anthropic.com](https://console.anthropic.com) and every step runs automatically.

   Optional: a **Last.fm API key** for similar tracks and tags.
5. Download the official Spotify logos from the [Spotify design guidelines](https://developer.spotify.com/documentation/design) and save them as `assets/spotify-logo-green.png` and `assets/spotify-logo-white.png`. They are used only for attribution and the login button.

To run locally, serve the folder over `http://127.0.0.1:<port>/` and add that address as a redirect URI.

## Permissions

The app asks Spotify for: reading your profile and playlists, creating and editing your playlists, uploading playlist covers, reading your library, top tracks and recently played (filters only), and reading and controlling playback (for the queue). Playback control requires Premium.

## Privacy

There is no server. Keys, tokens, ratings and profiles stay in your browser's local storage. Requests go directly from your browser to Spotify, Anthropic and Last.fm. Ratings can be exported and imported as JSON; keys are never included in the export. On a shared computer, use **Settings → Forget keys and log out** to remove the keys and the Spotify session from that browser.

## Notes

- Spotify only returns the track list of playlists you own, so only those are listed.
- Claude can be wrong about obscure tracks; descriptors are estimates, and that is why your ratings, not Claude, have the last word.

This project is not affiliated with or endorsed by Spotify.
