"use strict";
// Garmin: what a person's own watch has recorded, from Garmin's Personal API
// through the three garmin sources (desk_display/providers/garmin.py): the
// day so far, each day of the past year in a few numbers, and the latest
// activities. One tile for each thing a glance is for: Body Battery, last
// night's sleep, steps, heart rate, stress, heart rate variability, intensity
// minutes, VO2 max and the activities themselves. Filling the screen with a
// tile shows the day against the clock where there is one, the past over a
// choice of stretches, and each day, night or activity as a row that opens
// its own page.
{
  const WEEK = 7;
  // How far back a chart may go: [days, label]. Nights and heart rate
  // variability are kept for three months, the rest for a year.
  const SHORT = [[28, "4 weeks"], [91, "3 months"]];
  const LONG = [...SHORT, [364, "Year"]];
  // How many rows of the past a list shows, the latest first.
  const MAX_ROWS = 60;
  const DAY = 86400;
  const METERS_A_MILE = 1609.344;
  const FEET_A_METER = 3.28084;
  const POUNDS_A_KILOGRAM = 2.20462;

  const count = new Intl.NumberFormat([], { maximumFractionDigits: 0 });
  const tenth = new Intl.NumberFormat([], { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const clockFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat([], { weekday: "short", month: "short", day: "numeric" });
  const longDayFormat = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric" });

  const known = (value) => value !== null && value !== undefined;
  const shown = (value, unit = "") => (known(value) ? `${count.format(value)}${unit}` : undefined);
  const clock = (moment) => (known(moment) ? clockFormat.format(new Date(moment * 1000)) : undefined);

  // The moment a calendar date ("2026-12-09") begins, by this display's clock.
  function startOf(date) {
    const [year, month, day] = date.split("-").map(Number);
    return Math.floor(new Date(year, month - 1, day).getTime() / 1000);
  }

  function dateOf(moment) {
    const at = new Date(moment * 1000);
    return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  }

  function dayName(date, long = false) {
    const today = dateOf(Date.now() / 1000);
    if (date === today) return "Today";
    if (date === dateOf(startOf(today) - DAY / 2)) return "Yesterday";
    return (long ? longDayFormat : dayFormat).format(new Date(startOf(date) * 1000));
  }

  // A length of time as a person says it: "7h 12m", "45m".
  function span(seconds) {
    if (!known(seconds)) return undefined;
    const minutes = Math.round(seconds / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
  }

  // A distance in the units the Garmin account is set to.
  function far(meters, units) {
    if (!known(meters) || meters <= 0) return undefined;
    return units === "metric" ? `${tenth.format(meters / 1000)} km` : `${tenth.format(meters / METERS_A_MILE)} mi`;
  }

  function climb(meters, units) {
    if (!known(meters)) return undefined;
    return units === "metric" ? `${count.format(meters)} m` : `${count.format(meters * FEET_A_METER)} ft`;
  }

  const mean = (values) => {
    const real = values.filter(known);
    return real.length ? real.reduce((sum, value) => sum + value, 0) / real.length : null;
  };

  // Garmin's own bands for a stress level.
  const stressWord = (level) => (!known(level) ? "" : level <= 25 ? "Resting" : level <= 50 ? "Low" : level <= 75 ? "Medium" : "High");
  const capital = (text) => (text ? text[0].toUpperCase() + text.slice(1) : "");
  // Intensity minutes as Garmin counts them: a vigorous minute is worth two.
  const intensity = (day) => (known(day.moderate) || known(day.vigorous) ? (day.moderate ?? 0) + 2 * (day.vigorous ?? 0) : null);

  // The outline of every tile: one figure, a line saying what it is, and a
  // smaller line under it. Each part may be text or a node.
  function tile(full, { figure, unit, what, under, state }) {
    const wrap = element("div", `garmin${full ? " full" : ""}${state ? ` ${state}` : ""}`);
    const line = element("div", "garmin-figure");
    line.append(figure ?? "–");
    if (unit) line.append(element("small", "", unit));
    wrap.append(line);
    for (const [className, part] of [["garmin-what", what], ["garmin-under", under]]) {
      if (!part) continue;
      const node = element("div", className);
      node.append(part);
      wrap.append(node);
    }
    return wrap;
  }

  // A bar filled as far as a share of something: steps towards a goal.
  function meter(share, colour) {
    const bar = element("div", "garmin-meter");
    const fill = element("span", "");
    fill.style.width = `${Math.max(0, Math.min(1, share || 0)) * 100}%`;
    fill.style.background = `var(--${colour})`;
    bar.append(fill);
    return bar;
  }

  // One bar cut into parts by how long each lasted: the stages of a night,
  // the kinds of stress in a day. `parts` is [[label, seconds, colour]].
  function split(parts) {
    const bar = element("div", "garmin-meter");
    const total = parts.reduce((sum, [, seconds]) => sum + (seconds ?? 0), 0);
    for (const [label, seconds, colour] of parts) {
      if (!seconds) continue;
      const part = element("span", "");
      part.style.width = `${(seconds / total) * 100}%`;
      part.style.background = `var(--${colour})`;
      part.title = label;
      bar.append(part);
    }
    return bar;
  }

  // What each colour of a split bar is, with how long it lasted.
  function splitKey(parts) {
    const key = element("div", "garmin-key");
    for (const [label, seconds, colour] of parts) {
      if (!known(seconds)) continue;
      const one = element("span", "garmin-key-part");
      const dot = element("i", "");
      dot.style.background = `var(--${colour})`;
      one.append(dot, `${label} ${span(seconds)}`);
      key.append(one);
    }
    return key;
  }

  const stagesOf = (night) => [["Deep", night.deep, "blue"], ["Light", night.light, "sky"], ["REM", night.rem, "mauve"], ["Awake", night.awake, "peach"]];
  const stressOf = (stress) => [["Rest", stress.rest, "blue"], ["Low", stress.low, "yellow"], ["Medium", stress.medium, "peach"], ["High", stress.high, "red"]];

  const heading = (text) => element("div", "garmin-head", text);

  // The last `days` days of a list of dated rows, whether or not each has a row.
  function lately(rows, days) {
    const from = dateOf(startOf(dateOf(Date.now() / 1000)) - (days - 1) * DAY + DAY / 2);
    return rows.filter((row) => row.date >= from);
  }

  // What every full-screen tile ends with: a choice of how far back, a chart
  // of that stretch, and its days as rows, the latest first, each opening a page.
  //   rows     dated rows, oldest first
  //   ranges   SHORT or LONG
  //   drawn    (rows in the stretch) => the options for chart(), less its window
  //   row      (one row) => { main, aside } for the list, or null to leave it out
  //   page     (one row) => opens that row's page
  function past(wrap, context, view, redraw, { title, rows, ranges, drawn, row, page }) {
    if (!ranges.some(([days]) => days === view.range)) view.range = ranges[0][0];
    const stretch = lately(rows, view.range);
    wrap.append(heading(title));
    wrap.append(
      choice(ranges, view.range, (picked) => {
        view.range = picked;
        redraw().catch((error) => context.toast(error.message));
      })
    );
    if (stretch.length > 1) {
      wrap.append(context.chart("past", { axes: true, every: DAY, window: `${view.range}d`, x: stretch.map((one) => startOf(one.date)), ...drawn(stretch) }));
    } else {
      wrap.append(message("Not enough days yet to draw."));
    }
    const list = element("div", "garmin-list");
    for (const one of [...stretch].reverse().slice(0, MAX_ROWS)) {
      const parts = row(one);
      if (parts) list.append(listRow({ figure: dayName(one.date), ...parts, onTap: () => page(one) }));
    }
    wrap.append(list);
  }

  // The page for one day: everything the watch counted that day, and the
  // night that ended on it.
  function dayPage(context, trends, date) {
    const day = trends.days.find((one) => one.date === date) ?? {};
    const night = trends.nights.find((one) => one.date === date);
    const varied = trends.hrv.find((one) => one.date === date);
    context.detail(dayName(date, true), (content) => {
      const minutes = intensity(day);
      content.append(
        facts([
          ["Steps", known(day.steps) ? `${count.format(day.steps)}${known(day.goal) ? ` of ${count.format(day.goal)}` : ""}` : undefined],
          ["Distance", far(day.meters, trends.units)],
          ["Floors climbed", shown(day.floors)],
          ["Calories burned", shown(day.total)],
          ["Of those, active", shown(day.active)],
          ["Intensity minutes", shown(minutes)],
          ["Moderate, vigorous", known(minutes) ? `${day.moderate ?? 0}, ${day.vigorous ?? 0}` : undefined],
          ["Resting heart rate", shown(day.resting, " bpm")],
          ["Heart rate", known(day.heart_low) && known(day.heart_high) ? `${day.heart_low} to ${day.heart_high} bpm` : undefined],
          ["Stress", known(day.stress) ? `${day.stress} (${stressWord(day.stress).toLowerCase()})` : undefined],
          ["Body Battery", known(day.battery_low) && known(day.battery_high) ? `${day.battery_low} to ${day.battery_high}` : undefined],
          ["Breaths a minute", shown(day.breath)],
          ["Blood oxygen", shown(day.oxygen, "%")],
        ])
      );
      if (night) {
        content.append(heading("The night before"), split(stagesOf(night)), splitKey(stagesOf(night)), facts(nightFacts(night, varied)));
      }
      if (!content.querySelector(".fact")) content.append(message("The watch recorded nothing that day."));
    });
  }

  function nightFacts(night, varied) {
    return [
      ["Asleep", span(night.seconds)],
      ["Sleep score", known(night.score) ? `${night.score}${night.word ? ` (${night.word})` : ""}` : undefined],
      ["Fell asleep", clock(night.start)],
      ["Woke", clock(night.end)],
      ["Sleep needed", known(night.need) ? span(night.need * 60) : undefined],
      ["Naps", night.naps ? span(night.naps) : undefined],
      ["Heart rate asleep", shown(night.heart, " bpm")],
      ["Heart rate variability", varied ? `${varied.night} ms` : undefined],
      ["Breaths a minute", known(night.breath) ? tenth.format(night.breath) : undefined],
      ["Blood oxygen", known(night.oxygen) ? `${count.format(night.oxygen)}%` : undefined],
      ["Stress asleep", shown(night.stress)],
    ];
  }

  function nightPage(context, trends, night) {
    const varied = trends.hrv.find((one) => one.date === night.date);
    context.detail(`Night to ${dayName(night.date, true)}`, (content) => {
      content.append(split(stagesOf(night)), splitKey(stagesOf(night)), facts(nightFacts(night, varied)));
    });
  }

  const SOURCES = {
    today: { key: "today", label: "Today from", type: "source", kind: "garmin_today" },
    trends: { key: "trends", label: "The past from", type: "source", kind: "garmin_trends" },
    activities: { key: "activities", label: "Activities from", type: "source", kind: "garmin_activities" },
  };
  const todayOf = (context) => context.load(context.settings.today || "garmin_today");
  const trendsOf = (context) => context.load(context.settings.trends || "garmin_trends");
  const synced = (today) => (known(today.synced) ? `${dayName(dateOf(today.synced))} ${clock(today.synced)}` : undefined);

  // Each widget's render: `draw(context, view, redraw)` builds the whole
  // body and gives it back. `view` holds what was picked while it is open.
  function renders(seconds, draw) {
    return (context) => {
      const view = { range: 28 };
      const redraw = async () => context.body.replaceChildren(await draw(context, view, redraw));
      context.refresh(seconds, redraw);
    };
  }

  registerWidget("garmin-battery", {
    name: "Body Battery",
    description: "Your Garmin Body Battery now, with what charged and drained it today. Fill the screen for the day against the clock and the highs and lows of the past year.",
    accent: "var(--blue)",
    title: "Body Battery",
    size: [3, 3],
    settings: [SOURCES.today, SOURCES.trends],
    styles: `
      /* Shared by every Garmin tile. A tablet may draw text larger than asked
         (its own text size setting), so a tile's lines add up to well under
         its height, none may be squeezed by another, and each is cut with
         "…" before it wraps. */
      .garmin { display: flex; flex-direction: column; justify-content: center; gap: 0.1em; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .garmin > * { flex: none; min-width: 0; }
      .garmin-figure { font-size: min(32cqh, 19cqw); font-weight: 300; line-height: 1; white-space: nowrap; }
      .garmin-figure small { margin-left: 0.3em; color: var(--muted); font-size: max(0.95rem, 0.28em); font-weight: 400; }
      .garmin-what, .garmin-under { color: var(--muted); font-size: max(0.95rem, min(9cqh, 4.6cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .garmin-what strong { color: var(--text); font-weight: 600; }
      .garmin.warn .garmin-figure, .garmin-what .warn { color: var(--peach); }
      .garmin-what .good { color: var(--green); }
      .garmin > .sparkline { flex: 1 1 0; min-height: 10cqh; margin-top: 3cqh; color: var(--accent); }
      .garmin-meter { display: flex; height: max(0.4rem, min(5cqh, 0.8rem)); margin: 3cqh 0 2cqh; border-radius: 99px; background: var(--inset); overflow: hidden; }
      .garmin-meter span { display: block; height: 100%; }
      @container (max-height: 8.5rem) { .garmin:not(.full) > .sparkline, .garmin:not(.full) > .garmin-meter { display: none; } }
      @container (max-height: 6rem) { .garmin:not(.full) > .garmin-under { display: none; } }
      .garmin.full { justify-content: flex-start; gap: 0.9rem; overflow-y: auto; scrollbar-width: none; }
      .garmin.full .garmin-figure { font-size: min(13cqh, 10cqw); }
      .garmin.full > .garmin-what, .garmin.full > .garmin-under { font-size: 1rem; white-space: normal; }
      .garmin.full > .sparkline { display: none; }
      .garmin.full > .garmin-meter, .detail-content .garmin-meter { height: 0.8rem; margin: 0; }
      .garmin .kit-chart { flex: none; height: min(40cqh, 20rem); min-height: 12rem; }
      .garmin-head { margin-top: 0.5rem; color: var(--muted); font-size: 0.85rem; font-weight: 600; }
      .garmin-key { display: flex; flex-wrap: wrap; gap: 0.3rem 1.1rem; margin: 0.5rem 0 1rem; color: var(--muted); font-size: 0.85rem; }
      .garmin-key-part { display: inline-flex; align-items: center; gap: 0.4em; white-space: nowrap; }
      .garmin-key-part i { width: 0.65em; height: 0.65em; border-radius: 50%; }
      .garmin.full > .garmin-key { margin: 0; }
      .garmin-list .figure { min-width: 6.5em; color: var(--muted); }
    `,
    render: renders(600, async (context, view, redraw) => {
      const today = await todayOf(context);
      const battery = today.battery;
      const levels = battery.readings;
      const gained = known(battery.charged) ? `+${battery.charged}` : null;
      const wrap = tile(context.maximized, {
        figure: known(battery.now) ? context.number("now", battery.now) : null,
        unit: "of 100",
        what: known(battery.now) ? (known(battery.at_wake) ? `${battery.at_wake} when you woke` : "Now") : "Nothing from the watch yet today",
        under: gained ? `${gained} charged, −${battery.drained ?? 0} drained` : null,
        state: known(battery.now) && battery.now <= 25 ? "warn" : "",
      });
      if (!context.maximized) {
        if (levels.length > 1) wrap.append(sparkline(levels.map(([, level]) => level)));
        return wrap;
      }
      const trends = await trendsOf(context);
      if (levels.length > 1) {
        wrap.append(
          context.chart("day", {
            x: levels.map(([moment]) => moment),
            axes: true,
            measure: "Body Battery",
            window: "today",
            range: [0, 100],
            series: [{ label: "Body Battery", values: levels.map(([, level]) => level), colour: "blue", fill: true }],
          })
        );
      }
      wrap.append(
        facts([
          ["Highest today", shown(battery.high)],
          ["Lowest today", shown(battery.low)],
          ["Charged", gained],
          ["Drained", known(battery.drained) ? `−${battery.drained}` : undefined],
          ["Watch last synced", synced(today)],
        ])
      );
      if (battery.events.length) {
        wrap.append(heading("What moved it today"));
        const list = element("div", "garmin-list");
        for (const event of battery.events) {
          const change = known(event.change) ? `${event.change > 0 ? "+" : "−"}${Math.abs(event.change)}` : "";
          list.append(listRow({ figure: clock(event.start) ?? "", main: `${capital(event.kind)}${event.minutes ? `, ${span(event.minutes * 60)}` : ""}`, aside: change }));
        }
        wrap.append(list);
      }
      past(wrap, context, view, redraw, {
        title: "Each day's highest and lowest",
        rows: trends.days.filter((day) => known(day.battery_high)),
        ranges: LONG,
        drawn: (days) => ({
          measure: "Body Battery",
          range: [0, 100],
          series: [
            { label: "Highest", values: days.map((day) => day.battery_high), colour: "blue" },
            { label: "Lowest", values: days.map((day) => day.battery_low), colour: "peach" },
          ],
        }),
        row: (day) => ({ main: `${day.battery_low} to ${day.battery_high}`, aside: known(day.stress) ? `Stress ${day.stress}` : "" }),
        page: (day) => dayPage(context, trends, day.date),
      });
      return wrap;
    }),
  });

  registerWidget("garmin-sleep", {
    name: "Sleep",
    description: "Last night's sleep from your Garmin: how long, the score and the stages. Fill the screen for the past three months of nights.",
    accent: "var(--mauve)",
    title: "Last night",
    size: [3, 3],
    settings: [SOURCES.today, SOURCES.trends],
    render: renders(900, async (context, view, redraw) => {
      const today = await todayOf(context);
      const trends = await trendsOf(context);
      // Before the watch has sent this morning's night, the latest it has.
      const night = today.sleep ?? trends.nights.at(-1);
      if (!night) return message("No sleep recorded yet.");
      const score = element("span", "");
      if (known(night.score)) score.append("Score ", element("strong", "", String(night.score)), night.word ? `, ${night.word}` : "");
      const wrap = tile(context.maximized, {
        figure: span(night.seconds),
        what: known(night.score) ? score : dayName(night.date),
        under: known(night.start) ? `${clock(night.start)} to ${clock(night.end)}${night.date === today.date ? "" : `, ${dayName(night.date)}`}` : null,
      });
      wrap.querySelector(".garmin-what").after(split(stagesOf(night)));
      if (!context.maximized) return wrap;
      wrap.querySelector(".garmin-meter").after(splitKey(stagesOf(night)));
      wrap.append(facts(nightFacts(night, trends.hrv.find((one) => one.date === night.date)).slice(4)));
      past(wrap, context, view, redraw, {
        title: "Each night",
        rows: trends.nights,
        ranges: SHORT,
        drawn: (nights) => ({
          format: { maximumFractionDigits: 1 },
          range: [0, null],
          series: [
            { label: "Asleep", values: nights.map((one) => one.seconds / 3600), colour: "mauve", bars: true, unit: " h" },
            { label: "Score", values: nights.map((one) => one.score), colour: "yellow", side: "right", range: [0, 100], unit: "" },
          ],
        }),
        row: (one) => ({ main: span(one.seconds), aside: known(one.score) ? `Score ${one.score}` : "" }),
        page: (one) => nightPage(context, trends, one),
      });
      return wrap;
    }),
  });

  registerWidget("garmin-steps", {
    name: "Steps",
    description: "Today's steps from your Garmin against your goal. Fill the screen for each day of the past year.",
    accent: "var(--green)",
    title: "Steps",
    size: [3, 3],
    settings: [SOURCES.today, SOURCES.trends],
    render: renders(600, async (context, view, redraw) => {
      const today = await todayOf(context);
      const trends = await trendsOf(context);
      const { value, goal, meters } = today.steps;
      const week = mean(lately(trends.days, WEEK).map((day) => day.steps));
      const reached = known(value) && known(goal) && value >= goal;
      const what = element("span", "");
      if (known(goal)) what.append(reached ? element("span", "good", "Goal reached") : `of ${count.format(goal)}`);
      if (far(meters, today.units)) what.append(`${known(goal) ? ", " : ""}${far(meters, today.units)}`);
      const wrap = tile(context.maximized, {
        figure: known(value) ? context.number("steps", value) : null,
        what: known(value) ? what : "Nothing from the watch yet today",
        under: known(week) ? `${count.format(week)} a day this past week` : null,
      });
      if (known(value) && goal) wrap.querySelector(".garmin-what").after(meter(value / goal, "green"));
      if (!context.maximized) return wrap;
      const month = lately(trends.days, 28).filter((day) => known(day.steps));
      const best = month.reduce((top, day) => (!top || day.steps > top.steps ? day : top), null);
      wrap.append(
        facts([
          ["Floors climbed", known(today.floors.value) ? `${today.floors.value}${known(today.floors.goal) ? ` of ${today.floors.goal}` : ""}` : undefined],
          ["Calories burned", shown(today.calories.total)],
          ["Of those, active", shown(today.calories.active)],
          ["4-week average", known(mean(month.map((day) => day.steps))) ? count.format(mean(month.map((day) => day.steps))) : undefined],
          ["Best of 4 weeks", best ? `${count.format(best.steps)}, ${dayName(best.date)}` : undefined],
          ["Goal reached", month.length ? `${month.filter((day) => known(day.goal) && day.steps >= day.goal).length} of ${month.length} days` : undefined],
          ["Watch last synced", synced(today)],
        ])
      );
      past(wrap, context, view, redraw, {
        title: "Each day",
        rows: trends.days.filter((day) => known(day.steps)),
        ranges: LONG,
        drawn: (days) => ({
          measure: "Steps",
          range: [0, null],
          series: [
            { label: "Steps", values: days.map((day) => day.steps), colour: "green", bars: true },
            { label: "Goal", values: days.map((day) => day.goal), colour: "overlay" },
          ],
        }),
        row: (day) => ({ main: count.format(day.steps), aside: far(day.meters, trends.units) ?? "" }),
        page: (day) => dayPage(context, trends, day.date),
      });
      return wrap;
    }),
  });

  registerWidget("garmin-heart", {
    name: "Heart rate",
    description: "Your resting heart rate today from your Garmin, with the day's beats. Fill the screen for the day against the clock and your resting rate over the past year.",
    accent: "var(--red)",
    title: "Heart rate",
    size: [3, 3],
    settings: [SOURCES.today, SOURCES.trends],
    render: renders(600, async (context, view, redraw) => {
      const today = await todayOf(context);
      const heart = today.heart;
      const beats = heart.readings;
      const wrap = tile(context.maximized, {
        figure: known(heart.resting) ? context.number("resting", heart.resting) : null,
        unit: "bpm resting",
        what: known(heart.week_resting) ? `${heart.week_resting} on average this past week` : known(heart.resting) ? "Today" : "Nothing from the watch yet today",
        under: known(heart.low) && known(heart.high) ? `${heart.low} to ${heart.high} today` : null,
      });
      if (!context.maximized) {
        if (beats.length > 1) wrap.append(sparkline(beats.map(([, beat]) => beat), { baseline: heart.resting ?? undefined }));
        return wrap;
      }
      const trends = await trendsOf(context);
      if (beats.length > 1) {
        wrap.append(
          context.chart("day", {
            x: beats.map(([moment]) => moment),
            axes: true,
            window: "today",
            series: [{ label: "Heart rate", values: beats.map(([, beat]) => beat), colour: "red", unit: " bpm" }],
          })
        );
      }
      wrap.append(
        facts([
          ["Lowest today", shown(heart.low, " bpm")],
          ["Highest today", shown(heart.high, " bpm")],
          ["Breaths a minute, awake", known(today.breath.awake) ? count.format(today.breath.awake) : undefined],
          ["Blood oxygen", shown(today.oxygen.average, "%")],
          ["Watch last synced", synced(today)],
        ])
      );
      past(wrap, context, view, redraw, {
        title: "Resting heart rate each day",
        rows: trends.days.filter((day) => known(day.resting)),
        ranges: LONG,
        drawn: (days) => ({ series: [{ label: "Resting", values: days.map((day) => day.resting), colour: "red", unit: " bpm" }] }),
        row: (day) => ({ main: `${day.resting} bpm resting`, aside: known(day.heart_high) ? `up to ${day.heart_high}` : "" }),
        page: (day) => dayPage(context, trends, day.date),
      });
      return wrap;
    }),
  });

  registerWidget("garmin-stress", {
    name: "Stress",
    description: "Today's average stress from your Garmin and how the day divided between rest and stress. Fill the screen for the past year.",
    accent: "var(--peach)",
    title: "Stress",
    size: [3, 3],
    settings: [SOURCES.today, SOURCES.trends],
    render: renders(600, async (context, view, redraw) => {
      const today = await todayOf(context);
      const stress = today.stress;
      const parts = stressOf(stress);
      const measured = parts.some(([, seconds]) => seconds);
      const wrap = tile(context.maximized, {
        figure: known(stress.average) ? context.number("stress", stress.average) : null,
        unit: "of 100",
        what: known(stress.average) ? `${stressWord(stress.average)} on average today` : "Nothing from the watch yet today",
        under: measured ? `Rest ${span(stress.rest ?? 0)}, high ${span(stress.high ?? 0)}` : null,
      });
      if (measured) wrap.querySelector(".garmin-what").after(split(parts));
      if (!context.maximized) return wrap;
      const trends = await trendsOf(context);
      if (measured) wrap.querySelector(".garmin-meter").after(splitKey(parts));
      wrap.append(facts([["Highest today", shown(stress.highest)], ["Garmin calls the day", capital(stress.word)], ["Watch last synced", synced(today)]]));
      past(wrap, context, view, redraw, {
        title: "Average stress each day",
        rows: trends.days.filter((day) => known(day.stress)),
        ranges: LONG,
        drawn: (days) => ({ measure: "Stress", range: [0, 100], series: [{ label: "Average stress", values: days.map((day) => day.stress), colour: "peach" }] }),
        row: (day) => ({ main: `${day.stress}, ${stressWord(day.stress).toLowerCase()}`, aside: known(day.battery_low) ? `Body Battery ${day.battery_low} to ${day.battery_high}` : "" }),
        page: (day) => dayPage(context, trends, day.date),
      });
      return wrap;
    }),
  });

  registerWidget("garmin-hrv", {
    name: "Heart rate variability",
    description: "Last night's heart rate variability from your Garmin, against your own balanced range. Fill the screen for the past three months.",
    accent: "var(--teal)",
    title: "HRV",
    size: [3, 3],
    settings: [SOURCES.trends],
    render: renders(1800, async (context, view, redraw) => {
      const trends = await trendsOf(context);
      const latest = trends.hrv.at(-1);
      if (!latest) return message("No heart rate variability yet. A watch that measures it needs about three weeks of nights first.");
      const balanced = latest.status === "balanced";
      const what = element("span", "");
      what.append(element("span", balanced ? "good" : latest.status === "unbalanced" || latest.status === "low" ? "warn" : "", capital(latest.status) || "Last night"));
      if (latest.date !== dateOf(Date.now() / 1000)) what.append(`, ${dayName(latest.date)}`);
      else if (known(latest.week)) what.append(`, ${latest.week} this week`);
      const wrap = tile(context.maximized, {
        figure: String(latest.night),
        unit: "ms",
        what,
        under: known(latest.balanced_low) ? `Your balance is ${latest.balanced_low} to ${latest.balanced_high}` : null,
      });
      if (!context.maximized) {
        const month = lately(trends.hrv, 28).map((one) => one.night);
        if (month.length > 1) wrap.append(sparkline(month, { baseline: latest.balanced_low ?? undefined }));
        return wrap;
      }
      wrap.append(facts([["7-night average", shown(latest.week, " ms")], ["Highest five minutes", shown(latest.high, " ms")], ["Low below", shown(latest.low, " ms")]]));
      past(wrap, context, view, redraw, {
        title: "Each night",
        rows: trends.hrv,
        ranges: SHORT,
        drawn: (nights) => ({
          series: [
            { label: "Night", values: nights.map((one) => one.night), colour: "teal", dots: true, unit: " ms" },
            { label: "7-night average", values: nights.map((one) => one.week), colour: "text", unit: " ms" },
            { label: "Balanced from", values: nights.map((one) => one.balanced_low), colour: "overlay", unit: " ms" },
            { label: "Balanced to", values: nights.map((one) => one.balanced_high), colour: "overlay", unit: " ms" },
          ],
        }),
        row: (one) => ({ main: `${one.night} ms`, aside: capital(one.status) }),
        page: (one) => {
          const night = trends.nights.find((other) => other.date === one.date);
          if (night) return nightPage(context, trends, night);
          return context.detail(`Night to ${dayName(one.date, true)}`, (content) => {
            content.append(facts([["Heart rate variability", `${one.night} ms`], ["7-night average", shown(one.week, " ms")], ["Status", capital(one.status)]]));
          });
        },
      });
      return wrap;
    }),
  });

  // The weeks of the past, Monday to Sunday as Garmin counts intensity
  // minutes, the latest last: [{ date (its Monday), days, minutes, goal }].
  function weeksOf(days) {
    const weeks = new Map();
    for (const day of days) {
      const at = new Date(startOf(day.date) * 1000);
      const monday = dateOf(startOf(day.date) - ((at.getDay() + 6) % 7) * DAY + DAY / 2);
      const week = weeks.get(monday) ?? { date: monday, days: [], minutes: 0, goal: null };
      week.days.push(day);
      week.minutes += intensity(day) ?? 0;
      week.goal = day.intensity_goal ?? week.goal;
      weeks.set(monday, week);
    }
    return [...weeks.values()];
  }

  registerWidget("garmin-intensity", {
    name: "Intensity minutes",
    description: "This week's intensity minutes from your Garmin against your weekly goal. Fill the screen for each day and each week.",
    accent: "var(--yellow)",
    title: "Intensity minutes",
    size: [3, 2],
    settings: [SOURCES.trends],
    render: renders(1800, async (context, view, redraw) => {
      const trends = await trendsOf(context);
      const weeks = weeksOf(trends.days);
      const week = weeks.at(-1);
      if (!week) return message("No intensity minutes yet.");
      const reached = known(week.goal) && week.minutes >= week.goal;
      const what = element("span", "");
      what.append(reached ? element("span", "good", "Goal reached") : known(week.goal) ? `of ${week.goal}` : "", " this week");
      const moderate = week.days.reduce((sum, day) => sum + (day.moderate ?? 0), 0);
      const vigorous = week.days.reduce((sum, day) => sum + (day.vigorous ?? 0), 0);
      const wrap = tile(context.maximized, {
        figure: context.number("minutes", week.minutes),
        unit: "min",
        what,
        under: `${moderate} moderate, ${vigorous} vigorous counted twice`,
      });
      if (week.goal) wrap.querySelector(".garmin-what").after(meter(week.minutes / week.goal, "yellow"));
      if (!context.maximized) return wrap;
      past(wrap, context, view, redraw, {
        title: "Each day",
        rows: trends.days.filter((day) => known(intensity(day))),
        ranges: LONG,
        drawn: (days) => ({ range: [0, null], series: [{ label: "Intensity minutes", values: days.map(intensity), colour: "yellow", bars: true, unit: " min" }] }),
        row: (day) => (intensity(day) ? { main: `${intensity(day)} min`, aside: `${day.moderate ?? 0} moderate, ${day.vigorous ?? 0} vigorous` } : null),
        page: (day) => dayPage(context, trends, day.date),
      });
      wrap.append(heading("Each week"));
      const list = element("div", "garmin-list");
      for (const one of [...weeks].reverse().slice(0, 26)) {
        list.append(
          listRow({
            figure: dayFormat.format(new Date(startOf(one.date) * 1000)),
            main: `${count.format(one.minutes)} min`,
            aside: known(one.goal) ? (one.minutes >= one.goal ? "Goal reached" : `${one.goal - one.minutes} short`) : "",
            onTap: () =>
              context.detail(`Week of ${longDayFormat.format(new Date(startOf(one.date) * 1000))}`, (content) => {
                content.append(facts([["Intensity minutes", `${count.format(one.minutes)}${known(one.goal) ? ` of ${one.goal}` : ""}`], ["Steps a day", known(mean(one.days.map((day) => day.steps))) ? count.format(mean(one.days.map((day) => day.steps))) : undefined], ["Resting heart rate", known(mean(one.days.map((day) => day.resting))) ? `${count.format(mean(one.days.map((day) => day.resting)))} bpm` : undefined]]));
                const days = element("div", "garmin-list");
                for (const day of one.days) days.append(listRow({ figure: dayName(day.date), main: `${intensity(day) ?? 0} min`, aside: known(day.steps) ? `${count.format(day.steps)} steps` : "", onTap: () => dayPage(context, trends, day.date) }));
                content.append(days);
              }),
          })
        );
      }
      wrap.append(list);
      return wrap;
    }),
  });

  registerWidget("garmin-fitness", {
    name: "VO2 max",
    description: "Your VO2 max and fitness age as your Garmin works them out. Fill the screen for the past twelve weeks.",
    accent: "var(--sapphire)",
    title: "VO2 max",
    size: [3, 2],
    settings: [SOURCES.trends],
    render: renders(3600, async (context, view, redraw) => {
      const trends = await trendsOf(context);
      const latest = trends.vo2.at(-1);
      const age = trends.age;
      if (!latest && !known(age.fitness)) return message("No VO2 max yet. The watch works it out from runs, rides and brisk walks outdoors.");
      const first = trends.vo2[0];
      const moved = latest && first && first !== latest ? latest.value - first.value : null;
      const wrap = tile(context.maximized, {
        figure: latest ? count.format(latest.value) : null,
        unit: "ml/kg/min",
        what: known(age.fitness) ? `Fitness age ${count.format(age.fitness)}${known(age.actual) ? `, you are ${age.actual}` : ""}` : latest ? dayName(latest.date) : null,
        under: known(moved) ? `${moved >= 0 ? "+" : "−"}${tenth.format(Math.abs(moved))} in twelve weeks` : null,
      });
      if (!context.maximized) return wrap;
      wrap.append(
        facts([
          ["VO2 max, exactly", latest ? tenth.format(latest.value) : undefined],
          ["Measured", latest ? dayName(latest.date) : undefined],
          ["Fitness age", known(age.fitness) ? tenth.format(age.fitness) : undefined],
          ["Your age", shown(age.actual)],
          ["Fitness age within reach", known(age.achievable) ? tenth.format(age.achievable) : undefined],
        ])
      );
      const ranges = [[28, "4 weeks"], [84, "12 weeks"]];
      // It opens on all twelve weeks, there being few readings in four.
      if (!view.opened) Object.assign(view, { opened: true, range: 84 });
      past(wrap, context, view, redraw, {
        title: "Each reading",
        rows: trends.vo2,
        ranges,
        drawn: (rows) => ({ measure: "VO2 max (ml/kg/min)", format: { maximumFractionDigits: 1 }, series: [{ label: "VO2 max", values: rows.map((one) => one.value), colour: "sapphire", dots: true }] }),
        row: (one) => ({ main: tenth.format(one.value), aside: "" }),
        page: (one) => dayPage(context, trends, one.date),
      });
      return wrap;
    }),
  });

  // What kind of thing an activity was: the icon for it, and whether it is
  // told by pace (on foot), by speed (on wheels) or by neither.
  function kindOf(key) {
    const kind = String(key || "");
    if (/swim/.test(kind)) return { icon: "waves", told: "swim" };
    if (/cycl|bik|ride/.test(kind)) return { icon: "bike", told: "speed" };
    if (/hik|mountain|climb|ski|snow/.test(kind)) return { icon: "mountain", told: "pace" };
    if (/run|walk|treadmill/.test(kind)) return { icon: "footprints", told: "pace" };
    if (/strength|weight|gym|hiit|pilates/.test(kind)) return { icon: "dumbbell", told: "" };
    if (/cardio|elliptical|stair|row/.test(kind)) return { icon: "heart-pulse", told: "" };
    return { icon: "activity", told: "" };
  }

  const kindName = (key) => capital(String(key || "activity").replace(/_/g, " "));

  // How fast an activity went, said the way that kind of activity is.
  function quick(activity, units) {
    const { told } = kindOf(activity.kind);
    if (!activity.speed || !told) return undefined;
    const metric = units === "metric";
    if (told === "speed") return metric ? `${tenth.format(activity.speed * 3.6)} km/h` : `${tenth.format((activity.speed * 3600) / METERS_A_MILE)} mph`;
    const over = told === "swim" ? (metric ? 100 : 91.44) : metric ? 1000 : METERS_A_MILE;
    const seconds = Math.round(over / activity.speed);
    const each = told === "swim" ? (metric ? "100 m" : "100 yd") : metric ? "km" : "mi";
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} a ${each}`;
  }

  // A swim is told in yards or meters, anything else in miles or kilometers.
  function length(activity, units) {
    if (kindOf(activity.kind).told !== "swim" || !activity.meters) return far(activity.meters, units);
    return units === "metric" ? `${count.format(activity.meters)} m` : `${count.format(activity.meters / 0.9144)} yd`;
  }

  const startText = (activity) => (known(activity.start) ? `${dayName(dateOf(activity.start))}, ${clock(activity.start)}` : "");
  const sizeText = (activity, units) => [length(activity, units), span(activity.moving ?? activity.seconds)].filter(Boolean).join(", ");

  function activityPage(context, activity, units) {
    context.detail(activity.name || kindName(activity.kind), (content) => {
      content.append(
        facts([
          ["What", kindName(activity.kind)],
          ["When", startText(activity)],
          ["Where", activity.place],
          ["Distance", length(activity, units)],
          ["Time", span(activity.seconds)],
          ["Moving", activity.moving && activity.moving !== activity.seconds ? span(activity.moving) : undefined],
          [kindOf(activity.kind).told === "speed" ? "Speed" : "Pace", quick(activity, units)],
          ["Climbed", activity.climb ? climb(activity.climb, units) : undefined],
          ["Heart rate", shown(activity.heart, " bpm")],
          ["Highest heart rate", shown(activity.heart_high, " bpm")],
          ["Calories", shown(activity.calories)],
          ["Steps", shown(activity.steps)],
          ["Steps a minute", shown(activity.cadence)],
          ["Power", shown(activity.power, " W")],
          ["Training effect", capital(activity.effect)],
          ["Aerobic effect", known(activity.aerobic) ? `${tenth.format(activity.aerobic)} of 5` : undefined],
          ["Anaerobic effect", known(activity.anaerobic) ? `${tenth.format(activity.anaerobic)} of 5` : undefined],
          ["Training load", shown(activity.load)],
          ["Intensity minutes", known(activity.moderate) || known(activity.vigorous) ? `${(activity.moderate ?? 0) + 2 * (activity.vigorous ?? 0)}` : undefined],
          ["Body Battery", known(activity.battery) ? `${activity.battery > 0 ? "+" : "−"}${Math.abs(activity.battery)}` : undefined],
          ["VO2 max", known(activity.vo2) ? count.format(activity.vo2) : undefined],
          ["Personal record", activity.record ? "Yes" : undefined],
        ])
      );
    });
  }

  registerWidget("garmin-activities", {
    name: "Activities",
    description: "The latest activities your Garmin recorded. Fill the screen for the past four weeks day by day, and tap an activity for its figures.",
    accent: "var(--sapphire)",
    title: "Activities",
    size: [6, 5],
    settings: [SOURCES.activities, { key: "rows", label: "Rows on the tile", type: "number", default: 6 }],
    styles: `
      .garmin-acts { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .garmin-acts.full { gap: 0.9rem; }
      .garmin-acts > * { flex: none; }
      .garmin-acts .kit-chart { height: min(34cqh, 18rem); min-height: 11rem; }
      .garmin-act-name { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .garmin-act-when { display: block; color: var(--muted); font-size: max(0.9rem, 0.85em); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .garmin-acts .list-row { align-items: center; }
      .garmin-acts .list-row .figure { min-width: 0; color: var(--accent); font-size: 1.25em; line-height: 1; }
      .garmin-acts .list-row .aside { font-size: 0.95rem; white-space: nowrap; }
    `,
    render: renders(900, async (context, view, redraw) => {
      const data = await context.load(context.settings.activities || "garmin_activities");
      const all = data.activities;
      if (!all.length) return message("No activities recorded yet.");
      const full = context.maximized;
      const wrap = element("div", `garmin-acts${full ? " full" : ""}`);
      const rowOf = (activity) => {
        const main = element("span", "");
        main.append(element("span", "garmin-act-name", activity.name || kindName(activity.kind)), element("span", "garmin-act-when", startText(activity)));
        return listRow({ figure: icon(kindOf(activity.kind).icon), main, aside: sizeText(activity, data.units), clamp: false, onTap: full ? () => activityPage(context, activity, data.units) : undefined });
      };
      if (!full) {
        wrap.append(...all.slice(0, Math.max(1, Number(context.settings.rows) || 6)).map(rowOf));
        return wrap;
      }
      const today = dateOf(Date.now() / 1000);
      const days = Array.from({ length: 28 }, (_, back) => dateOf(startOf(today) - (27 - back) * DAY + DAY / 2));
      const minutes = days.map((date) => Math.round(all.filter((one) => known(one.start) && dateOf(one.start) === date).reduce((sum, one) => sum + (one.moving ?? one.seconds ?? 0), 0) / 60));
      const week = all.filter((one) => known(one.start) && one.start >= startOf(today) - 6 * DAY);
      wrap.append(
        facts([
          ["Past 7 days", `${week.length} ${week.length === 1 ? "activity" : "activities"}`],
          ["Time", week.length ? span(week.reduce((sum, one) => sum + (one.moving ?? one.seconds ?? 0), 0)) : undefined],
          ["Distance", far(week.reduce((sum, one) => sum + (one.meters ?? 0), 0), data.units)],
          ["Calories", week.length ? count.format(week.reduce((sum, one) => sum + (one.calories ?? 0), 0)) : undefined],
        ]),
        heading("Time in activities each day"),
        context.chart("days", { x: days.map(startOf), axes: true, every: DAY, window: "28d", range: [0, null], series: [{ label: "In activities", values: minutes, colour: "sapphire", bars: true, unit: " min" }] }),
        heading("Latest first")
      );
      const kinds = [...new Set(all.map((one) => kindOf(one.kind).icon))];
      const names = { footprints: "On foot", bike: "Cycling", waves: "Swimming", mountain: "Hills", dumbbell: "Strength", "heart-pulse": "Cardio", activity: "Other" };
      if (kinds.length > 1) {
        if (!kinds.includes(view.kind)) view.kind = "";
        wrap.append(
          choice([["", "All"], ...kinds.map((kind) => [kind, names[kind]])], view.kind ?? "", (picked) => {
            view.kind = picked;
            redraw().catch((error) => context.toast(error.message));
          })
        );
      }
      const list = element("div", "garmin-list");
      list.append(...all.filter((one) => !view.kind || kindOf(one.kind).icon === view.kind).map(rowOf));
      wrap.append(list);
      return wrap;
    }),
  });
}
