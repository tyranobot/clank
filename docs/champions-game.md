# Pokemon Champions: thinking up a team, and building it in the game

Clank reads this before he opens the game, and keeps the second half up to date himself. The rules for the game (what may be spent, what is never pressed, the yes a build needs) are in the tablet tools' instructions, in `desk_display/tablet_tools.py`, and are not repeated here. `docs/decisions.md` says how this came about.

## Thinking up a team

A team is six Pokemon for ranked doubles, each with a held item, an ability, a nature (the game calls it Stat Alignment), stat points and four moves, and a plan for playing it. A team that is only six names is not finished, and neither is one with no plan.

**What to read.**

| For | Read |
|---|---|
| Who is used most, and who is rising | `read_source("champions_ranks")` |
| How often each one's team wins | `read_source("champions_tiers")` |
| The whole teams and cores brought most | `read_source("champions_archetypes")` |
| What players run on one Pokemon: moves, items, abilities, natures, stat points, usual teammates, each with its share | `read_source("champions_pokemon", path="rows[].[kind, name, share]", values={"champions_name": "incineroar"})`. One call; without the path the reply is too long to show whole. The kinds are `move`, `held_item`, `ability`, `stat_alignment` (the nature), `stat_points` and `teammate`; for the stat points add `points` to the path |
| One Pokemon's types and base stats, by form | `read_source("champions_forms", values={"champions_name": "incineroar"})` |
| What the person owns, and the teams they have | The `box`, `team` and `shown` settings of the "My team" widget, in `dashboards/champions.local.json` |

Names in an address are lower case with hyphens, as the ranking's `id` spells them.

**The method.**

1. Start from what the person asked for: a Pokemon to build around, a style (rain, sun, Trick Room, Tailwind, a Mega), or "the best I can make". If they gave nothing, ask one question, or offer two or three different ideas in a sentence each and let them choose.
2. Choose from what they own. A team they cannot field is no use, and Clank does not recruit. If the box on the dashboard is empty or old, say so and offer to read it from the game first. When an idea badly wants a Pokemon they do not own, say which, and give the best one they do own for that job beside it.
3. Build around a core of two or three that the data shows together (the `teammate` rows, the archetypes), then fill the jobs a doubles team needs: speed control (Tailwind, Trick Room, Icy Wind), Fake Out or redirection, something that stops the most used attackers, a way to hit each of the top ten at least neutrally, and one plan for a Trick Room opponent.
4. One item each, no item twice: the game does not allow it. One Mega Stone does its work per battle; a second is only a second choice.
5. Take each set from what players actually run (the rows for that Pokemon), and change it only for a reason that can be said in a sentence: a stat point spread that outspeeds a named threat, a move that covers the team's weakness.
6. Check it before offering it: what the six are weak to together, which of the top ten each can hit and survive, who leads against the two or three most common teams. The "My team" widget draws much of this once the team is on it.
7. Write it on the dashboard as its own block, under a line with a short name for it (`=== Rain ===`), in the layout the comment at the top of `client/widgets/champions.js` gives, with `EVs:` for the stat points. Set `shown` to that name and show the dashboard. Leave the teams already there as they are.
8. Write how to play it, under the same name, in the widget's `plans` setting (below). Then say it aloud briefly: the six, the idea, the two leads, the one weakness to mind.

**The plan for playing it.** In ranked doubles each player sees the other's six, brings four and leads two. The plan says what to do with that, in lines of a label, a colon and a sentence or two, which the widget shows under "How to play it". At most sixteen lines; these, in this order, leaving out what does not apply:

- `Idea:` how the team wins, in one sentence.
- `Leads:` the usual two, and what each does on the first turn.
- `Back:` the usual two behind them, and when each comes in.
- `Mega:` which one evolves, and the game in which the other one does instead.
- `Speed:` who sets Tailwind or Trick Room or lowers speed, and who outspeeds what once it is up, by name.
- `Against <a team or a Pokemon>:` one line for each of the three or four opponents met most now (the archetypes, the top of the ranking): which four to bring, which two to lead, and the first turn. Name the opponent as the ranking does.
- `Against Trick Room:` always one line for this.
- `Mind:` the one or two things that beat this team, and the answer to each.
- `If behind:` how the team comes back, or what to save for the end.

Every line must follow from the sets on the team and from the data: a lead that uses a move the Pokemon does not have is worse than no plan. Say "usually" where the data only suggests. When a team changes, change its plan with it. When the person asks how to play a team that has no plan yet, write one the same way.

The person's teams are theirs, so they live in `dashboards/champions.local.json`, never in `dashboards/champions.json`: `{"widgets": {"team": {"team": "...", "plans": "...", "shown": "...", "read": "...", "box": "..."}}}`. `plans` is laid out as `team` is: a `=== name ===` line for each team, with its lines under it. Read the file first and write it whole, as valid JSON, changing only what you mean to. `read` is the day the teams were last read out of the game ("7 December"). `box` is what they own, names separated by commas, with the day it was read at the end in brackets.

## In the game

Coordinates are x across and y down, from 0 to 1000 of the picture, on the Galaxy Tab A11+ held on its side. Look before each press the first time through a screen: a button may have moved since this was written.

### Walked, November 2026 (reading)

- **Starting.** The game may open straight on the Box, or on the title screen: START is low in the middle (500, 790). It loads for a while; look again, and press once more if the title is still there. A notice about an unfinished battle may follow, with OK at (500, 801).
- **Home.** BOX is at the top right (870, 285). BATTLE, TRAIN, RECRUIT and SHOP are not it.
- **Box.** The team's name is the button at the top left (125, 138), with its six Pokemon listed under it. Note which team is chosen as you arrive, and choose it again before leaving. Pressing the name opens "Select a Battle Team", a list that scrolls; a grayed team with a padlock does not exist. Press a team's row of Pokemon (420, the row's middle) to choose it, which returns to the box showing that team. At the right of each team are three buttons: a pencil, a dotted circle and a copy. They were never pressed while reading; what they do is not known yet.
- **One Pokemon.** Press the first Pokemon in the list at the left (125, 232) once. It gets a green outline and a panel opens at the right, with "Check summary" (739, 817) and "Train Pokemon" beside it, which spends VP. While a Pokemon has the green outline, pressing another one in the list swaps their places, which changes the team: press the same two again to put them back.
- **Summary.** One Pokemon: its name and types along the bottom; each stat at the left with the stat points spent on it in the last column; "Stat Alignment", which is its nature; its four moves and its ability at the right. The arrow at the right of the bottom bar (904, 812) goes to the next Pokemon of the team. The back arrow at the top left (90, 66) returns to the box.
- **Held items.** They show in the box only as small pictures. "Held Items" at the top (479, 68) lists every item by name; the ones this team holds carry a small green badge. Slide the list to see it all. Pressing an item or a Pokemon on that screen hands the item over. "Pokemon" at the top (479, 68) goes back.
- **The whole box.** A grid, five to a row, sorted by date acquired. Slide it at x 394, between columns, about 360 a slide. A red hourglass marks a timed loan: leave those out of the box written down, since they go back. A star badge marks one that is on a team.
- A full read of three teams took about 45 presses.

### Not walked yet (building)

Find each of these out with one look and one press at a time, and write it here, in the same manner as above, when you are back at the display:

- How a team's six are changed: which of the three buttons beside a team edits it, how a Pokemon is taken off and another from the box put on, and whether the change needs saving.
- Whether a team can be renamed there (do not rename one unless the person asked).
- The training screen behind "Train Pokemon": how stat points are set (plus and minus buttons, a slider, typing), how a nature, an ability and each move are changed, what each change costs, where the cost and the person's VP and training tickets are shown, how a ticket is chosen in place of VP, and what the confirming screen looks like.
- How a held item is given to a Pokemon and taken from one, and how to tell an item that is free from one another team is holding.
- Where the person's VP and tickets can be read before starting and after finishing.

If something here turns out wrong, correct it. Keep it to what a picture showed.
