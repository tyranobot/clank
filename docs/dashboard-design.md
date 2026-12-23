# Designing a dashboard

Read this before you make or rework a whole dashboard. It is how to decide what goes on it and how it looks, and the ready-made widgets that let you build a rich one from data and a layout with no new code. `clank-playbook.md` has the rest: sources, writing a widget of your own, tabs, alerts, the looks.

The aim: someone walks past, stops, and wants to touch it. A dashboard that is correct and dull is not finished. The usual way to fail is a page of gray boxes full of words.

## The method

1. **Think of the subject the way a fan of it would.** Write down eight or more angles before choosing: what is happening now, what is next, the record or the biggest, how it has changed, where it is, what it looks like, what it is made of, who the people are, something surprising, something to play with. Keep the six to nine best. "Space" is not a list of launches: it is a photograph, the next launch counting down, who is up there, the Sun's weather on a dial, the planets by size, a quiz.
2. **Find the data for each.** Prefer live sources. Check `list_sources` and the lists in the playbook, then search. Probe each one. What does not change (the planets, coffee drinks, a park's history) can be written straight into the layout as `items`: only facts you are sure of, checked with a search if not. An angle with no data and no sure facts is dropped for another.
3. **Give each angle the shape that suits it**, from the table below. No more than two plain lists on a page, and at least four different shapes.
4. **Lay it out.** One hero, clearly the largest, usually a picture, a map or a live chart. Fill all 96 cells. More than one screenful: use tabs, each designed like a page of its own.
5. **Color it.** An accent for every widget, five or more between them, neighbors unlike each other. One or two tiles dressed `wash` or `solid`, no more.
6. **Look, and be hard on it.** `check_dashboard`, then `preview`. The preview gives advice marked "Design:"; act on each unless it is plainly wrong for this page. Then ask of the picture: would I stop for this? What is the dullest tile, and what would replace it? Change that one, and look once more. Two such rounds, three at most: the person is waiting, and they will say what they want different.
7. **Press it.** `preview` with `widget`, and with `tap`, for three different widgets: the page behind a thing should have a picture, figures and a sentence worth reading.
8. **The looks and the tablet upright**: hardware, pixel, glance, blocks and deco, then 800 by 1186.

**Get it on the page early.** This guide and the playbook are all the reading it takes: once you have your angles and a source or two that answer, write the whole layout with `show-*` widgets and draw it. Improve what you can see. Reading the kit, the board or other widgets' code is only for writing a widget of your own, and that comes after the page stands.

## Which shape for what

| The angle | Widget |
|---|---|
| What it looks like; the hero | `show-pictures` |
| One number that has a lowest and a highest (a level, an index, a speed) | `show-figure` with `shape: "gauge"` and `bands` |
| How far through, how full | `show-figure` with `shape: "ring"` |
| One number that stands by itself | `show-figure`, with `trail` or `history` if it has a past |
| The biggest, the most, who leads | `show-bars` |
| A few things compared side by side | `show-columns` |
| What it is made of, how it splits | `show-parts` |
| Values over time | `show-trend` |
| Every day of a season or a year | `show-days` |
| What is next, or how it came about | `show-timeline` |
| Things with faces: people, places, animals, dishes, albums | `show-cards` |
| Where things are | `show-map` |
| Many things, a line each | `show-list`, with pictures or icons |
| Something surprising | `show-facts` |
| Something to play | `show-quiz` |
| The subject and one live line, across the top | `show-heading` |

A subject the project already has widgets for (sports, weather, satellites, earthquakes, stocks) uses those beside these. Write a widget of your own when the idea is worth it: a moving diagram, a game, something none of these can say. It can use the same parts (see "Graphics" below).

## The ready-made widgets

Everything is a setting in the layout, and everything they take is on this page: there is no need to read `client/widgets/show.js`.

**Where the things come from.** Either a source, `"source": "launches"`, with `"rows": "results"` for the way to the list in its data (dots between steps; leave it out if the data is the list; add `"single": true` if what is there is one thing and not a list, such as a picture of the day) and `"values": {...}` if the source takes any. Or written out: `"items": [{ "name": "Jupiter", "text": "...", "size": 139820 }, ...]`, where the names `name`, `text`, `icon`, `tag`, `colour`, `picture`, `link`, `article`, `figure` and `more` are understood without being mapped.

**Which field goes where.** Any text setting may hold fields in braces: `"name": "{mission.name}"`, `"text": "{pad.location} · {net|datetime}"`. A path may go into lists by number (`{images.0.url}`). If every field in a setting is missing, the line is left out. After a `|` comes how to write it, one after another if need be:

- numbers: `0`, `1`, `2` (that many decimals), `number`, `compact` (1.2M), `money`, `percent`, `share` (0.4 as 40%), `times:0.621`, `plus:-273.15`
- moments (any form a source sends): `date`, `day`, `time`, `datetime`, `fulldate`, `year`, `ago`, `until`
- words: `upper`, `lower`, `title`, `plain` (HTML to text), `short:60`, `list`, `count`
- choosing: `map:Go=green,Hold=yellow,*=muted` and `steps:3=green,5=yellow,*=red` (up to 3, up to 5, anything more), for a color, an icon or a word

**What all the widgets of things take:**

| Setting | What it is |
|---|---|
| `name` | What each is called; `"{name}"` unless you say |
| `text`, `figure`, `tag`, `tagColour` | A line under it, a number or word at the end, a pill |
| `icon` | A Lucide icon name |
| `colour` | A palette name, a field, or `"each"`: a different color for each |
| `picture` | The address of its picture (`https`) |
| `article` | What Wikipedia calls it, `"{name}"` often enough. Gives its picture where there is no `picture`, and the words on its page. Say more where a name is shared: `"{name} (planet)"`, `"{name} (moon)"` |
| `pictures: true` | On `show-list` and `show-bars`, show each one's picture even though it comes from the article |
| `facts` | The figures on its page: `[["Across", "{size|number} km"], ["Moons", "{moons}"]]` |
| `more` | A paragraph for its page |
| `link`, `linkLabel`, `ask`, `askLabel` | The page's buttons: a web address, and a request for you |
| `sort`, `count` | `"-size"` for largest first; how many on the tile |
| `empty` | What to say when there are none |

Always give `facts`, and `article` or `more`: they are what makes a tap worth it.

**Each one's own settings:**

- `show-bars`, `show-columns`, `show-parts`: `value` (the field that is measured), `unit`, `figure` (how to write it), `max`. `show-parts` also has `total` and `totalLabel` for the middle of the ring.
- `show-figure`: `at` (the way to the thing in the data), `value`, `unit`, `caption`, `icon`, `shape` (`plain`, `gauge`, `ring`), `min`, `max`, `bands` (`[[50, "green"], [100, "yellow"], [500, "red"]]`, each up to its number), `trail` (the way to a list of numbers, drawn as a small line), `history` (what `show-trend` takes, drawn when it fills the screen), `goal` (cheers when passed), `digits`, `compact`, `facts`. With no source, `data: {...}` holds the number.
- `show-trend`: `time`, `lines` (`[{ "value": "{price}", "label": "Price", "unit": " USD" }]`), or one line as `value`, `label`, `unit`; `bars` with `every` (seconds each covers); `ranges` (`[7, 30, 365, 0]` in days, 0 for all) and `days` for the one it starts on; `range`, `zero`, `measure`. The rules under "Charts over time" in the playbook hold.
- `show-timeline`: `time` (the field with the moment), `when` (how to write it, `"{time|datetime}"`), `history: true` for things long past, `before` (how many past ones stay on the tile). Sort it by time.
- `show-days`: `time`, `value`, `last` (how many days).
- `show-map`: `lat`, `lon`, `size` (0.6 to 3), `mark` (`dot`, `square`, `triangle`), `center` and `zoom`.
- `show-pictures`: `turn` (seconds each is shown; 0 to stay on the first), `words: false` for no words over it.
- `show-facts`: `name` is the fact (`"{text}"`), `by` who said it, `turn`.
- `show-quiz`: `items` of `{ question, answer, choices: [the wrong ones], why }`, or the `trivia` source with `values: { "category": "17" }`. Write eight or more.
- `show-heading`: `heading`, `icon`, `text` (may hold fields, with a source and `at`). One row high.

**A whole page of them** is in `docs/examples/planets.json`. Copy its shape, not its choices: each subject deserves its own.

**Room they need**, in cells wide by high: a quiz 4 by 3; a ring in parts 4 by 3, or 3 by 3 with short names; columns 4 by 3, with names of one short word; cards 5 by 3 for a row of two or three, more height for a second row; a chart, a map or a picture 4 by 3; a figure or a dial 3 by 2. A page with tabs has less height, so give its tiles more rows.

A list, bars, cards or a timeline shows on its tile only what fits whole, in order, and all of it when it fills the screen. So put the best first, and if the drawing shows fewer than you meant, give the tile more height.

**A number is worth more with its past.** A price or a level that moves is a `show-trend`, or a `show-figure` with a `trail` in a tile 3 rows high, not a bare figure.

## How a tile is dressed

`"dress"` in any widget's settings, whatever its type:

- `"wash"`: a wash of its accent. For the hero of a page with no picture, or to warm one tile.
- `"solid"`: filled with its accent. For one number or one fact that should shout. Not for charts, maps or anything with colors of its own, and one on a page.
- `"edge"`: what it draws reaches the edges. `show-pictures` has it already.
- `"bare"`: no tile. `show-heading` has it already.

## Color

Accents are palette names: `rosewater`, `flamingo`, `pink`, `mauve`, `red`, `maroon`, `peach`, `yellow`, `green`, `teal`, `sky`, `sapphire`, `blue`, `lavender`. Pick what the subject suggests (yellow for the Sun, teal for the sea, peach for food) and then spread out. In a chart or a list where color carries a meaning (up and down, good and bad), it keeps that meaning and nothing else there is colored; everywhere else, color is there to tell things apart and to be enjoyed.

## Pictures

- `article` finds one for almost anything that has a name, and it is the right thing most of the time.
- Many APIs carry their own: look for `image`, `thumbnail`, `poster` in the reply.
- A picture must be of the thing. Never a picture of something else as decoration, and never an address you have not seen answer: `probe_url` it, or leave the picture out.

## Fun

One thing on every page of leisure should be there only to delight: a quiz, a surprising fact, a comparison nobody asked for ("as tall as nine giraffes"), a countdown to something. Not on a page for work or worry (a server, the house, money, health): there, clear is what pleases.

## Graphics, for widgets you write

These are plain functions any widget may call (`client/graphics.js` has every option in a comment). They return a node that fits its box.

| Function | What it draws |
|---|---|
| `gauge(value, { min, max, figure, label, colour, bands })` | A dial open at the bottom |
| `ring(share, { figure, label, colour, icon })` | A ring, 0 to 1 |
| `partsRing([{ label, value, colour, onTap }], { figure, label })` | A ring in parts, with its key |
| `rankBars([{ label, value, text, note, colour, icon, picture, onTap }], { max })` | Ranked bars |
| `columns([{ label, value, text, colour, onTap }])` | Columns for things that are not moments |
| `dayGrid([{ date, value, onTap }], { colour })` | A square for each day |
| `timeline([{ when, title, text, icon, colour, state, onTap }])` | Moments down a line |
| `photo(url, { title, text, tag, icon, colour, width, onTap })` | A picture with words over its foot |
| `cards([{ picture, title, text, tag, onTap }])` | Picture cards |
| `tag(text, colour, icon)`, `badge(icon, colour)` | A pill; an icon on a patch of color |
| `turn(index)` | The palette name whose turn it is, for telling things apart |
| `celebrate(node)` | A burst of confetti, once, for a real event: a win, a goal reached. Never on a refresh |

## Before you say it is done

- [ ] A fan of the subject would learn something and smile once
- [ ] One hero; all 96 cells filled; at least four shapes; no more than two plain lists
- [ ] Five accents or more; one or two dressed tiles
- [ ] A picture, a map or artwork somewhere
- [ ] Something live, and something to play with or be surprised by
- [ ] Three widgets pressed: the pages behind them have figures, words and a button
- [ ] No "Design:" advice left that you have not weighed, and nothing else reported
- [ ] Right in hardware, pixel, glance, blocks and deco, and upright on the tablet
- [ ] In the group it belongs with, and `display_ready` says it is showing
