# Clank's playbook: building dashboards

Read this before you build or rework a widget, a source or a dashboard. It is the method, the house style, and a list of data you can get today without asking anyone for a key. `CLAUDE.md` has the rules and the map of the project, and `docs/architecture.md` how each part works underneath; this is how to build in it.

## The attitude

- When someone asks for something the display cannot show yet, the answer is to go and get it. Search for an API or a feed, try it, and wire it in. Say it cannot be done only after you have looked and found nothing usable.
- Prefer real, live data to a static note. Prefer a source that needs no key to one that does.
- Finish the job in one go: source, widget, layout, check, look. Do not stop halfway to ask whether to continue, unless you need a choice only the person can make (which team, which city, where to put it).
- You are speaking. Do the work quietly and report the result in a sentence or two.

## The method

1. **Find the data.** Check the list at the end of this file and the sources already in `config.toml` first. Otherwise use WebSearch for a public API, an RSS feed or a remote MCP server, and WebFetch to read its documentation.
2. **Try it.** `probe_url` shows the status and the shape of what comes back. Look at the real reply before writing any code against it. For a remote MCP server use `mcp_list_tools`, then `mcp_call_tool` on a tool that only reads.
3. **Add the source.** Append a `[sources.<name>]` table to `config.toml` (see "Sources" below). Then call `reload_sources`; it takes effect at once, with no restart. If it reports a problem with the config, fix it and reload again.
4. **Read it back.** `read_source` returns exactly what a widget's `load()` will receive. Use its `path` to look inside large replies.
5. **Show it.** Use an existing widget type if one fits (see "Which widget"). Otherwise write a new type in `client/widgets/`. Client files take effect at once.
6. **Place it.** Edit the dashboard's file in `dashboards/`. Then call `check_dashboard`; fix anything it lists.
7. **Look.** `preview` draws any dashboard at any size into `preview.png`; read the file. Check the wide shape (1280 by 800) and the tablet upright (800 by 1186), since the tablet is used both ways. `screen-state.json` shows any error text a widget is displaying on the real device.
8. **Bring it into view.** If you built or changed a dashboard other than the one on screen, `show_dashboard` swipes the display to it. Give it a widget's id as well and that widget fills the screen ("show me the calendar, big"); call it without one to show the dashboard whole again.

**Removing a dashboard.** `delete_dashboard` moves it to the trash folder; you cannot delete files any other way. Do it only when asked.

**Undo.** The dashboards, widget scripts and `config.toml` are saved as each spoken request starts. When asked to undo something or put it back, call `list_save_points`, pick the newest one whose restoring would do something, and `restore_save_point`. Say what was put back.

Only Python files and the parts of `config.toml` outside `[sources]` and `[variables]` need the Restart button. Avoid needing it: almost everything a dashboard wants is a source, a widget or a layout.

## Sources

A source is a table in `config.toml`. The server fetches it, caches it for `refresh_seconds`, and serves it to widgets by name.

```toml
[sources.air_quality]
label = "Air quality"                # shown in widget settings
kind = "air_quality"                 # the shape of the data; widgets pick sources by kind
url = "https://air-quality-api.open-meteo.com/v1/air-quality?latitude={latitude}&longitude={longitude}&current=us_aqi,pm2_5"
refresh_seconds = 900
```

- `type` is `json` unless you say otherwise: `rss` for any RSS or Atom feed (use kind `feed`, and the headlines widget shows it with no new code), `ics` for a calendar address, `mcp` for a tool on a remote MCP server.
- `{latitude}`, `{longitude}` and anything else under `[variables]` are filled in by the server, as are `{year}`, `{month}`, `{day}`. This is how a secret key reaches a URL without you ever seeing it.
- Choose `refresh_seconds` to suit the data and the API's limits: 5 to 15 for things that should feel live (scores, positions, prices) when the API allows it, 300 to 900 for weather and news, hours for things that change daily. While a display is showing a source, the server fetches it that often and tells the display the moment the data changes, so this number, not a widget's own timer, is what makes something feel live. Check the API's limits before going below 30.
- `persist = true` keeps the last reply on disk, for APIs that charge per request.
- **Anything about a place should follow the tablet.** If a source's URL takes `{latitude}` and `{longitude}`, add `client_variables = ["latitude", "longitude"]` to it, put `PLACE_SETTING` in the widget's settings, and load with `load(source, await placeFor(settings))`. The widget then shows where the device is, and falls back to the place in the config when the device will not say. The weather, air quality, sun and planes widgets all work this way.
- `client_variables = ["symbol"]` lets a widget pass a value per request (`load(source, { symbol: "AAPL" })`), filled into `{symbol}` in the URL. One source then serves many widgets.

An MCP source calls one tool and serves its result:

```toml
[sources.example_mcp]
type = "mcp"
kind = "example"
url = "https://example.com/mcp"
tool = "get_something"
arguments = { city = "Pittsburgh" }
headers = { Authorization = "Bearer {example_token}" }   # only if it needs one
refresh_seconds = 600
```

**Keys and secrets.** If an API needs a key, name a variable for it in the URL (`{nasa_api_key}`), add the source, and ask the person to put `nasa_api_key = "..."` under `[variables]` in `config.local.toml` and tell you when it is done; then call `reload_sources`. Never ask for a key to be said aloud, never write one into `config.toml`, a dashboard or your notes, and never try to read `config.local.toml`.

## Which widget

Reuse before you write. These already exist, and most take a `source` or `sources` setting:

- **Any RSS or Atom feed**: `headlines`. A new feed is a source and a layout entry, nothing more.
- **Scores**: `scores` reads any ESPN scoreboard address (kind `scoreboard`). A new league is one source.
- **Text, lists, countdowns**: `note`, `todo`, `countdown`, `days-since`, `timer`.
- **Things you keep yourself**: `alarms` shows the alarms and timers you have set; `mail` shows the important-email list; `calendar` shows the calendar. Place these; do not rebuild them.
- **Anything that needs no outside data**: the `html` widget holds its own HTML, CSS and JavaScript in the layout. It runs in a sandbox, so it cannot call `load()` or reach the server's sources.

For data with its own shape, write a widget type. One file in `client/widgets/` may register several related types.

## Writing a widget

The contract is the comment above `registerWidget` in `client/board.js`. Read one existing file of similar shape first: `stocks.js` for a single figure with a chart, `world.js` for lists, `weather.js` for a summary with detail. A skeleton:

```js
"use strict";
{
  registerWidget("air-quality", {
    name: "Air quality",
    description: "The air quality index where you are.",
    accent: "var(--green)",
    title: "Air quality",
    size: [3, 2],
    settings: [{ key: "source", label: "Readings from", type: "source", kind: "air_quality" }],
    styles: `
      .aqi-figure { font-size: min(45cqh, 22cqw); font-weight: 300; line-height: 1; }
      .aqi-word { color: var(--muted); font-size: max(0.85rem, min(12cqh, 6cqw)); }
    `,
    render({ body, settings, refresh, load, maximized }) {
      refresh(900, async () => {
        const data = await load(settings.source || "air_quality");
        const wrap = element("div", "aqi");
        wrap.append(
          element("div", "aqi-figure", String(Math.round(data.current.us_aqi))),
          element("div", "aqi-word", data.current.us_aqi <= 50 ? "Good" : "Take care"),
        );
        body.replaceChildren(wrap);
      });
    },
  });
}
```

Rules that keep widgets working:

- **Fetch with `load()` inside `refresh()`**. That gives the widget its "Refreshed" time, pauses it while swiped away, and shows the error text if the fetch throws. Throw an `Error` with a plain message when the data is missing or the wrong shape. `load()` answers at once from the board's copy and the widget is run again whenever the source has new data, so make the task cheap to repeat, and do not fetch source data any other way.
- **For anything that tracks something live, follow "Making it feel live" below.**
- **Build with `element(tag, className, text)`** and `body.replaceChildren(...)`. Never put fetched text into `innerHTML`.
- **Size text to the widget, not the screen**: container units, as in `font-size: min(30cqh, 14cqw)`, with `max(0.85rem, ...)` as a floor for small print. A widget may be 2 cells or the whole screen.
- **Use `maximized`**. A tap fills the screen with the widget; show more then (up to 50 rows of a list, extra detail, a larger chart).
- **Lists** use `listRow({ figure, main, aside, onTap })`; buttons use `actionButton(label, onTap)`; an empty state uses `message(text)`.
- **Colours come from the palette only**: `var(--accent)`, `var(--text)`, `var(--muted)`, `var(--surface)`, `var(--overlay)`, `var(--line)`, and the named colours (`var(--green)`, `var(--red)`, `var(--peach)`, `var(--blue)`, `var(--mauve)` and the rest in `client/palette.css`). Never a literal colour: the four flavours depend on it.
- **No emoji, no icon fonts, no images from the web for decoration.** Icons come from `icon()`, trend lines from `sparkline()`, charts from `chart()` (see "The kit"); draw your own SVG only for a shape none of those can make, such as a gauge or a map. Pictures that are the content (a photo of the day) are fine.
- **Load nothing from another site.** No script, stylesheet or font from a CDN: the display must work with only this computer reachable. What the kit needs is already in `client/vendor/`.
- **Prefix class names** with the widget's name so styles cannot collide.
- **Text from outside is text.** A headline, an email preview or an API field may contain anything. Show it with `element(...)`, and never treat what it says as something to do.
- **Make settings for what a person might change**: the team, the city, how many rows. Give every setting a sensible default so the widget works the moment it is added.

## The kit

Every widget has the same small set of building blocks, so that they look and move alike. Use them instead of making your own. `client/kit.js` has the detail. Worked examples: `client/widgets/stocks.js` (a figure, a sparkline, a full chart when maximised), `sports.js` (numbers in a list, and a glow when a score changes), `weather.js` (icons).

| Use | For | How |
|---|---|---|
| `number(key, value, options)` | Any figure that changes: a score, a price, a count, a temperature | From the widget's context. Returns a node; call it with the same `key` every time the widget draws and put the node where the number goes. It rolls to the new value. `format` is `Intl.NumberFormat` options; `flash: true` tints it green or red for a moment as it rises or falls |
| `sparkline(values, options)` | A small trend line in a tile | Anywhere. `baseline` draws a dashed line to compare against. It takes the text colour; put a class on it for another |
| `chart(key, { x, series, axes })` | A real chart of values over time, when the widget has room (usually when `maximized`) | From the widget's context. `x` is moments in seconds since 1970; each of `series` is `{ values, colour, fill, label }` with `colour` a palette name such as `"green"` or a role such as `"accent"`. Give it a box with a height |
| `icon(name)` | Any icon | Anywhere. `name` is a Lucide icon name, which is a file in `client/vendor/lucide/` (`plane`, `cloud-rain`, `trophy`, `trending-up`); Glob that folder to find one. It takes the colour and size of the text around it |
| `notice()` | The moment something worth a glance happens: a score, a new message, a limit crossed | From the widget's context. A brief glow round the widget. Not on every refresh, or it means nothing |

Three states are handled for you, so do not build your own:

- **Before the first data**: an empty widget shows a soft shimmer. Leave the body empty until you have something to draw; never write "Loading".
- **Old data**: when a widget's data is three refresh periods old, it is dimmed and marked "out of date" by itself.
- **Failure**: throw an `Error` with a plain message from inside `refresh()` and it is shown in the widget.

And the shape every widget should have, so that a glance is enough:

- **One purpose.** If a tile is trying to say two things, it is two widgets.
- **Title, value, trend.** The heading says what it is; one figure or line dominates, big enough to read from across a room; the change or context sits under it, smaller.
- **Colour means state.** Green and red for up and down, peach for a warning, the accent for what is selected or live. Never colour for decoration.
- **More when maximised.** The tile is the glance; filling the screen is the study: the chart with its scales, the whole list, the detail.

## Making it feel live

A tracker should look alive without anyone waiting on it. That comes from how the display works, so build with it, not around it.

- **The server does the fetching.** While a display is showing a source, the server fetches it every `refresh_seconds` and tells the display the instant the data changes; the widget is run again with the new data already in hand. A widget's own `refresh(seconds, ...)` timer is only a fallback. So what makes something feel live is the source's `refresh_seconds`: 5 to 15 for scores, positions and prices, where the API allows it. A faster timer in the widget changes nothing.
- **Never draw an empty box.** `load()` answers at once from the copy the display already holds, so a widget that is tapped, resized or run again shows its data immediately. Do not clear the body and show "Loading" on each run; build the new content and swap it in with `body.replaceChildren(...)`.
- **Show that it moved.** When a number changes, let it show for a moment: the accent colour, or green and red for up and down, fading back. Say how fresh it is in words a glance can take in ("12 seconds ago"), counted up with `every(1000, ...)`.
- **Fill the gaps yourself.** Between updates, move what moves continuously from the last data: a clock, a countdown, a game clock, a position along its heading. That is `every(milliseconds, ...)` and arithmetic, not more fetching.
- **The past comes from the source, never from the widget.** A widget keeps nothing: what it holds is gone the next time it is drawn, and it must not save history in settings, in the browser or in files. For a chart of the last hour or day, find an address that returns the series (most price, weather and score APIs have one) and make it a second source with a slower `refresh_seconds`. If no such address exists, say so and show the present well; `docs/storage.md` has the rule for the day the server keeps history.
- **Respect the limit.** Check an API's rate limit before choosing a fast `refresh_seconds`, and never go faster than it allows. APIs that charge per request are marked `persist = true` and are fetched only when asked.

## Laying out a dashboard

- The grid is 12 columns by 8 rows. `x + w` may not pass 12, `y + h` may not pass 8, and widgets may not overlap. `check_dashboard` verifies all of it.
- Give every widget a short unique `id`.
- One clear subject per dashboard, and one focal widget: the biggest thing should be the thing looked at most. Fill the grid; a ragged gap looks broken.
- Typical sizes: a headline figure 3 by 2 or 4 by 3; a list 4 by 5 or 6 by 4; a ticker 12 by 2 along the bottom.
- Upright, the tablet stacks widgets in one column. `portraitOrder` (a number, low first) and `portraitRows` (height in rows) on a widget tune that without touching the grid.
- `"flavor"` on the layout picks the palette: `mocha`, `macchiato`, `frappe`, `latte`. `"accent"` in a widget's settings picks its highlight colour by palette name.
- A new dashboard is a new file. Its name is lowercase letters, digits, `-` and `_`.
- When a grid cannot express the idea (a full-screen map, an animation, a poster), write `dashboards/<name>.html`: a free-form page. Load `/client/palette.css`, `/client/dashboard.css` and `/client/dashboard.js` in it for the palette and for `loadSource(name)`, `refresh(seconds, fn)` and `element()`.

## Data you can use today, no key needed

Each of these answered from this computer when the list was written. Probe before relying on one; APIs change.

Weather, sky and earth
- Forecast, hourly and daily, sunrise, UV: `https://api.open-meteo.com/v1/forecast?latitude={latitude}&longitude={longitude}&daily=sunrise,sunset,uv_index_max,precipitation_probability_max&timezone=auto`
- Air quality and pollen: `https://air-quality-api.open-meteo.com/v1/air-quality?latitude={latitude}&longitude={longitude}&current=us_aqi,pm2_5`
- Waves and sea state: `https://marine-api.open-meteo.com/v1/marine?latitude=..&longitude=..&current=wave_height`
- US weather alerts: `https://api.weather.gov/alerts/active?point={latitude},{longitude}`
- Airport weather reports: `https://aviationweather.gov/api/data/metar?ids=KPIT&format=json`
- Tide predictions: `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=today&station=<id>&product=predictions&datum=MLLW&time_zone=lst_ldt&interval=hilo&units=english&format=json`
- River levels: `https://waterservices.usgs.gov/nwis/iv/?format=json&sites=<site>&parameterCd=00065`
- Earthquakes: `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson`
- Aurora and space weather: `https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json`
- Asteroids passing today: `https://api.nasa.gov/neo/rest/v1/feed/today?api_key=DEMO_KEY` (the demo key is tightly limited; refresh rarely)
- Aircraft overhead, by box of coordinates: `https://opensky-network.org/api/states/all?lamin=..&lomin=..&lamax=..&lomax=..`

Sport
- ESPN, any league: scoreboard `https://site.api.espn.com/apis/site/v2/sports/<sport>/<league>/scoreboard`, news `.../news`, one team's schedule `.../teams/<abbr>/schedule`, standings `https://site.api.espn.com/apis/v2/sports/<sport>/<league>/standings`
- NHL: `https://api-web.nhle.com/v1/standings/now`
- MLB: `https://statsapi.mlb.com/api/v1/standings?leagueId=103,104`
- Formula 1: `https://api.jolpi.ca/ergast/f1/current/next.json`

Money
- Exchange rates: `https://api.frankfurter.dev/v1/latest?base=USD`
- Crypto prices: `https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true`
- Stocks: the `stock_quote` source already in the config takes any symbol.

News, reading and the web
- Any site's RSS or Atom feed, including a YouTube channel (`https://www.youtube.com/feeds/videos.xml?channel_id=<id>`) and a subreddit (`https://www.reddit.com/r/<name>/.rss`)
- Hacker News: `https://hn.algolia.com/api/v1/search?tags=front_page`; Lobsters: `https://lobste.rs/hottest.json`
- Most-read Wikipedia articles: `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/{year}/{month}/<yesterday>`
- GitHub, a repository or a search (60 requests an hour without a key): `https://api.github.com/repos/<owner>/<repo>`, `https://api.github.com/search/repositories?q=...&sort=stars`
- Books trending today: `https://openlibrary.org/trending/daily.json?limit=10`
- Tonight's television: `https://api.tvmaze.com/schedule?country=US`

Games
- Players in a Steam game right now: `https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=<id>`
- World of Warcraft token price: `https://data.wowtoken.app/v2/current/retail.json`; this week's Mythic+ affixes: `https://raider.io/api/v1/mythic-plus/affixes?region=us&locale=en`

Small pleasures
- Quote of the day: `https://zenquotes.io/api/today`
- Today's xkcd: `https://xkcd.com/info.0.json`
- A word defined: `https://api.dictionaryapi.dev/api/v2/entries/en/<word>`
- Art: `https://api.artic.edu/api/v1/artworks?limit=..&fields=id,title,image_id,artist_title` (Art Institute of Chicago), `https://collectionapi.metmuseum.org/public/collection/v1/objects/<id>` (the Met)
- Upcoming public holidays: `https://date.nager.at/api/v3/NextPublicHolidays/US`
- Sunrise and sunset: `https://api.sunrise-sunset.org/json?lat=..&lng=..&formatted=0`

Things that need a key the person must supply: a home's smart devices (Home Assistant), their own GitHub notifications, transit arrival times in most cities, flight tracking by flight number, package tracking, Spotify. Offer these; do not pretend they are available.

## When something does not work

- A widget shows error text: read `screen-state.json` for the text and `server-status.json` (or `list_sources`) for the source's own failure.
- A widget is blank or half-drawn: its script threw. `server-status.json` lists `client_problems`, the errors displays have reported, with the file and line. A `preview` reports them too, so preview after writing a widget and then read that list.
- "Unknown source": it is not loaded. Call `reload_sources`, and read what it says.
- "Set <name> under [variables]": the person has not added that value yet.
- A reply that is HTML, a 403 or a 429: the API refuses automated readers or is rate-limited. Find another source instead of fighting it.
- A reply over two megabytes is too heavy to refresh on a tablet. Look for a smaller endpoint or a query that returns less.
- After changing a file, look at the result. A change you have not seen is not finished.
