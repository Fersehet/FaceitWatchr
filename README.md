<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-animated.svg">
    <img src="public/logo-animated-light.svg" alt="FaceitWatchr" height="72">
  </picture>
</h1>

Build your own Faceit overlays (Elo, level, K/D, session stats, …) for OBS and host them yourself. The server polls Faceit and stores your statistics, you design the overlay in the editor, and OBS shows it as a browser source.

<p align="center">
  <img src="docs/screenshots/overlay.png" alt="Finished overlay as it appears in OBS" width="420">
</p>

## What it looks like

**Editor:** switch stats on or off, pick colours, copy the OBS link.

![Editor with overlay preview](docs/screenshots/editor.png)

**Pick your stats:** every stat can be shown or hidden on its own, each one has a fixed spot. Colours are set under **Design**.

**All-time, season and session:** the stats at the bottom (win rate, K/D, HS %, ADR, matches) rotate between your all-time, season and session values. Under **Design** you choose which of the three are shown and how many seconds each one stays. Session values appear once you have played a match in the session. In the session and the season, every map of a best-of-3 league match counts as its own game: a 2 / 1 adds two wins and one loss. ADR is the real ADR everywhere (damage of all maps divided by all rounds), and HS % is the share of your kills that were headshots. The recent matches and the Elo chart in the statistics tab show one box or point per map as well: two boxes for a 2 / 0 or 0 / 2, three for a 2 / 1 or 1 / 2. They grow in one after another, and the crown sits on each map where you had the most kills. The session restarts automatically after midnight in the server's time zone (set `TZ`, e.g. `TZ=Europe/Berlin` in Docker), as soon as no match was recorded for 2 hours, so a session that runs past midnight resets 2 hours after your last game. To count the session from an earlier time, set **Session start** (date and time) under the session info in the editor; a start time set by hand stays until you press **Restart session**, which switches back to the automatic session. When a new Faceit season starts (Season 10: December 9, 2026), the season start date switches to that day automatically. During the 10 placement matches Faceit hides your Elo, so the overlay shows your matchmaking wins and losses instead, the level shows a question mark and the boxes of those matches show no Elo. When Faceit shows your new Elo after the tenth, the change from your Elo before the season is spread over the 10 placement matches (wins gain as much as losses cost; marked as estimated). A date you set in the editor stays until the next reset.

![Editor with the stats list](docs/screenshots/editor-widgets.png)

**New game animation:** when a game comes in, Elo today and your Elo count up or down, the session wins or losses count up, the stats row that is showing (win rate, K/D, HS %, ADR, matches) counts to its new values, the level bar and the numbers under it fill or empty along with them, and the box of the new game grows in on the left while the older ones move over. If you were match MVP, the crown then drops onto the box with a small bounce (also when Faceit reports the MVP a little later). Elo, Elo today, wins/losses and the new box change together: if Faceit's profile is late with the new Elo, FaceitWatchr takes it from Faceit's Elo history. Only if neither has it after about three updates, the game shows with an estimate and the Elo follows later. The overlay keeps the old state until everything about the new game is there: the Elo, Faceit's profile values (all-time) and Faceit's season stats including that game. Then it all changes at once. If Faceit is late with something for about five updates, the overlay shows what it has. Everything starts together and uses the same timing. On a level change the bar runs over into the next level and the level badge switches at that moment. Turn it on or off under **Design** with **Animation on a new game**; hover over that option to see a preview with your overlay as it is right now plus one random win or loss. It is skipped when your system asks for reduced motion.

Faceit's all-time stats often come one update after the game. The overlay then swaps them in while the stats row shows session or season, so they never jump in view; if only all-time is shown, they count to the new values.

<p align="center">
  <img src="docs/screenshots/new-game.gif" alt="Overlay animation after an MVP win: Elo today, the Elo, the wins and the matches count up, the new game's box grows in and the crown drops onto it" width="440">
</p>

**Statistics:** Elo history of your last 20 matches, the current season and all Faceit levels at a glance.

**Saved matches:** below that, every match FaceitWatchr has saved. Click one to see your stats in that match (K/D/A, ADR, HS %, MVPs, rating, Elo after) and the scoreboard of both teams. The rating is HLTV Rating 1.0, calculated from kills, deaths, rounds and multi-kills (1.00 = average); Faceit doesn't show a rating itself. League matches played as best of 3 count as one match with all maps: the result is the map score (for example 2 / 1), and kills, ADR and rating are over all maps. When you open such a match you can switch between all maps together and each single map, each with its own stats and scoreboard. League matches saved before this version are read again in the background, so their second and third map show up too. Pick a day to see only the matches of that day. The list is split into pages with arrows at the bottom; choose 10, 25, 50 or 100 matches per page, and your browser remembers it. Matches saved before this version get their scoreboard and rating from Faceit in the background, a few seconds per match, so the rating shows up in the list without opening each match and stays after a reload.

![Statistics view with Elo history, season, levels and the saved matches with one match opened](docs/screenshots/stats.png)

The overlay and editor screenshots and the animation use the stats of donk (Faceit donk666, as of Oct 25, 2026), played back in demo mode. The statistics screenshot shows the sample data of demo mode. The editor is available in English, German, Russian, French and Spanish.

## Requirements

- [Node.js](https://nodejs.org) 22.13 or newer
- A Faceit API key (without a key everything runs in demo mode with sample data)

## Getting a Faceit API key

1. Log in at [developers.faceit.com](https://developers.faceit.com).
2. Create an app in the **App Studio**.
3. Under **API Keys**, create a key of type **Server side**.

## Setup and start

```bash
git clone https://github.com/Fersehet/FaceitWatchr.git
cd FaceitWatchr
npm install
cp .env.example .env   # Windows: copy .env.example .env
```

Put at least this into `.env`:

```env
FACEIT_API_KEY=your-key
ADMIN_PASSWORD=a-long-password
```

Then start it:

```bash
npm start
```

Open **http://localhost:3000** in your browser and sign in with user `admin` and your password. If `ADMIN_PASSWORD` is left empty, the server runs locally: no login, the editor opens directly and only this computer can reach it. Enter your Faceit nickname in the editor and design your overlay.

## Adding it to OBS

1. In the editor under **Add to OBS**, copy the URL, e.g. `http://localhost:3000/overlay/abcd1234`.
2. In OBS choose **Add source → Browser** and paste the URL.
3. Set the width and height shown below the URL in the editor (420 × 170 at 100 % size). On a 1440p or 4K canvas, pick a larger **Size in OBS** under Design first so the overlay stays sharp.

If the server runs on another machine, set `ADMIN_PASSWORD` (without it the server only listens on this computer) and use its IP instead of `localhost`. Overlays can be read without signing in, the editor cannot.

## Troubleshooting

- **The editor shows "Demo mode (sample data)":** the server found no API key. The console window says why when it starts. Check that `.env` has a line `FACEIT_API_KEY=your-key` and restart the server. On Windows, make sure the file is called `.env` and not `.env.txt`.
- **"Too many attempts":** after 10 wrong passwords the login is locked for up to 15 minutes.
- **The editor says the API key is invalid:** create a new key of type **Server side** at [developers.faceit.com](https://developers.faceit.com) and put it into `.env`.
- **The editor says the player was not found or has no CS2 profile:** check the spelling of your Faceit nickname in the editor.
- **The editor says the rate limit was reached:** set a higher `POLL_INTERVAL_SECONDS` in `.env` (default 60).
- **Nothing shows up in OBS:** open the OBS URL in your browser. If it stays empty there, copy the URL again from the editor under **Add to OBS**. If the server runs on another machine, use its IP instead of `localhost`.
- **The overlay is cut off in OBS:** set the width and height of the Browser source to the values shown in the editor under **Add to OBS**.
- **Changes don't show up after an update:** an old server may still be running in the background and holding port `3000`. Close every terminal running `npm start` (or end the `node` processes), then run `npm start` once. If the port is used by something else, set another one, e.g. `PORT=3001` in `.env`.
- **The Elo of a match looks wrong:** if Faceit's Elo history can't be read, or several matches ended between two checks, the Elo is estimated and shown faded. Enter the real Elo under **Elo of recent matches** in the editor. Hub and tournament matches without Elo show 0.

## Updating

```bash
git pull
npm install
npm start
```

Your overlays and statistics live in `data/` and are kept. More settings (port, poll interval, storage location) are listed in `.env.example`.
