"use strict";
// The house, as its thermostat reports it: how warm and how damp it is
// inside, what the heating and cooling are doing, how long they have run, and
// how that compares with the weather outside. The readings come from one
// source of kind "climate" (a "homekit" source), which also keeps the last
// day and a half; the outside comes from the weather source.
{
  const SOURCE = { key: "source", label: "Thermostat", type: "source", kind: "climate", default: "house" };
  const WEATHER = { key: "weather", label: "Weather source", type: "text", default: "weather" };
  const whole = { maximumFractionDigits: 0 };
  const tenth = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  const SVG = "http://www.w3.org/2000/svg";
  const degrees = (value) => (value == null ? "" : `${Math.round(value)}°`);
  // Between these the air indoors is usually called comfortable.
  const DRY = 30;
  const DAMP = 55;
  const DAY = 86400;

  function lasting(minutes) {
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }

  const heatsBelow = (data) => (data.mode === "auto" ? data.heat_to : data.mode === "heat" ? data.target : null);
  const coolsAbove = (data) => (data.mode === "auto" ? data.cool_to : data.mode === "cool" ? data.target : null);

  // What the system is doing, in a few words: "Heating to 65°".
  function doing(data) {
    if (data.state === "heating") return `Heating to ${degrees(heatsBelow(data) ?? data.target)}`;
    if (data.state === "cooling") return `Cooling to ${degrees(coolsAbove(data) ?? data.target)}`;
    if (data.mode === "off") return "The system is off";
    if (data.mode === "auto") return `Holding ${degrees(data.heat_to)} to ${degrees(data.cool_to)}`;
    return `Set to ${degrees(data.target)}`;
  }

  const STATE_ICONS = { heating: "flame", cooling: "snowflake", idle: "circle-pause" };
  const STATE_WORDS = { heating: "Heating", cooling: "Cooling", idle: "Idle" };
  const FILLING = "This fills in as the server watches: a point every five minutes, a day and a half in all. It starts again when the server restarts.";

  function shape(tag, attributes) {
    const node = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }

  // A dial is three quarters of a circle, open at the bottom. `share` is how
  // far round it a value sits, 0 to 1.
  const SWEEP = 270;
  const RADIUS = 76;
  function pointAt(share, radius = RADIUS) {
    const angle = ((135 + SWEEP * Math.max(0, Math.min(share, 1))) * Math.PI) / 180;
    return [100 + radius * Math.cos(angle), 100 + radius * Math.sin(angle)];
  }
  function arc(from, to, className) {
    const [start, end] = [pointAt(from), pointAt(to)];
    const long = (to - from) * SWEEP > 180 ? 1 : 0;
    return shape("path", { d: `M ${start[0]} ${start[1]} A ${RADIUS} ${RADIUS} 0 ${long} 1 ${end[0]} ${end[1]}`, class: className });
  }

  // The thermostat as a dial: the range it holds, where it heats and where it
  // cools, and a mark where the house is now.
  function dial(data) {
    const step = data.unit === "F" ? 5 : 2;
    const known = [data.temperature, heatsBelow(data), coolsAbove(data)].filter((value) => value != null);
    const low = Math.floor((Math.min(...known) - 2 * step) / step) * step;
    const high = Math.ceil((Math.max(...known) + 2 * step) / step) * step;
    const share = (value) => (value - low) / (high - low);
    const svg = shape("svg", { viewBox: "0 0 200 200", class: "house-dial-ring" });
    svg.append(arc(0, 1, "track"));
    const [heat, cool] = [heatsBelow(data), coolsAbove(data)];
    if (heat != null) svg.append(arc(0, share(heat), `heat${data.state === "heating" ? " on" : ""}`));
    if (cool != null) svg.append(arc(share(cool), 1, `cool${data.state === "cooling" ? " on" : ""}`));
    for (const value of [heat, cool]) {
      if (value == null) continue;
      const [x, y] = pointAt(share(value), RADIUS + 16);
      const label = shape("text", { x, y, class: "mark" });
      label.textContent = degrees(value);
      svg.append(label);
    }
    if (data.temperature != null) {
      const [x, y] = pointAt(share(data.temperature));
      svg.append(shape("circle", { cx: x, cy: y, r: 7.5, class: "now" }));
    }
    return svg;
  }

  // A ring filled to a percentage, with the comfortable stretch marked.
  function ring(percent) {
    const svg = shape("svg", { viewBox: "0 0 200 200", class: "house-dial-ring" });
    svg.append(arc(0, 1, "track"), arc(DRY / 100, DAMP / 100, "band"));
    if (percent != null) {
      const [x, y] = pointAt(percent / 100);
      svg.append(shape("circle", { cx: x, cy: y, r: 9, class: "now" }));
    }
    return svg;
  }

  // The last day as a strip, coloured where the system ran. It is the glance;
  // the chart behind the tile is what a finger reads.
  function strip(past, now) {
    const svg = shape("svg", { viewBox: "0 0 288 10", preserveAspectRatio: "none", class: "house-strip" });
    svg.append(shape("rect", { x: 0, y: 0, width: 288, height: 10, rx: 2, class: "track" }));
    past.times.forEach((time, at) => {
      const x = 288 - (now - time) / 300;
      const [heating, cooling] = [past.heating[at], past.cooling[at]];
      if (x < 0 || (!heating && !cooling)) return;
      const bar = shape("rect", { x: x - 1, y: 0, width: 1.1, height: 10, class: heating >= cooling ? "heat" : "cool" });
      bar.style.opacity = String(0.35 + 0.65 * Math.max(heating, cooling));
      svg.append(bar);
    });
    return svg;
  }

  // The weather outside in the thermostat's own unit: now, feels like, and
  // each hour of today so far. Null when the weather cannot be had.
  async function outside(load, settings, unit) {
    try {
      const weather = await load(settings.weather || "weather");
      const theirs = String(weather.current_units?.temperature_2m ?? "").includes("F") ? "F" : "C";
      const turn = (value) => (value == null || theirs === unit ? value : unit === "F" ? (value * 9) / 5 + 32 : ((value - 32) * 5) / 9);
      const now = Date.now() / 1000;
      const hours = weather.hourly.time
        .map((text, at) => ({ time: new Date(text).getTime() / 1000, value: turn(weather.hourly.temperature_2m[at]) }))
        .filter((hour) => hour.time <= now && hour.time > now - DAY);
      return {
        now: turn(weather.current.temperature_2m),
        feels: turn(weather.current.apparent_temperature),
        high: turn(weather.daily?.temperature_2m_max?.[0]),
        low: turn(weather.daily?.temperature_2m_min?.[0]),
        hours,
      };
    } catch {
      return null;
    }
  }

  // One number of the thermostat's history for each of the last so many
  // days, midnight to midnight here. Null if the source keeps no history.
  async function pastDays(source, field, count) {
    const midnight = new Date().setHours(0, 0, 0, 0) / 1000;
    try {
      const reply = await fetch(`/api/history/${encodeURIComponent(source)}?field=${field}&since=${midnight - (count - 1) * DAY}&step=${DAY}`);
      return reply.ok ? await reply.json() : null;
    } catch {
      return null;
    }
  }

  const STYLES = `
    .house { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
    .house-figure { font-size: min(38cqh, 20cqw); font-weight: 300; line-height: 1.05; }
    .house-figure small { margin-left: 0.1em; color: var(--muted); font-size: 0.4em; font-weight: 400; }
    .house-figure .house-degree { vertical-align: 1.1em; }
    .house-under { flex: none; color: var(--muted); font-size: max(0.85rem, min(10cqh, 4.6cqw)); line-height: 1.25; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    .house-figure { flex: none; }
    .house-under strong { color: var(--text); font-weight: 600; }
    .house-under .warmer { color: var(--peach); }
    .house-under .cooler { color: var(--blue); }
    .house .sparkline { flex: 1; min-height: 0; margin-top: 4cqh; color: var(--accent); }
    .house .kit-chart { flex: 1; min-height: 7rem; margin-top: 0.4rem; }
    .house .facts { margin-top: 1rem; }
    .house h3 { margin: 1.1rem 0 0.2rem; color: var(--muted); font-size: 0.85rem; font-weight: 600; }
    .maximized .house-figure { font-size: max(2.5rem, min(13cqh, 9cqw)); line-height: 1.1; }
    .maximized .house-under { margin-top: 0.3rem; font-size: max(1rem, min(4cqh, 2.6cqw)); }

    .house-dial { position: relative; flex: 1; min-height: 0; display: grid; place-items: center; container-type: size; }
    .house-dial-ring { position: absolute; inset: 0; width: 100%; height: 100%; }
    .house-dial-ring path { fill: none; stroke-width: 11; stroke-linecap: round; }
    .house-dial-ring .track { stroke: var(--overlay); }
    .house-dial-ring .heat { stroke: var(--peach); opacity: 0.4; }
    .house-dial-ring .cool { stroke: var(--blue); opacity: 0.4; }
    .house-dial-ring .band { stroke: var(--green); opacity: 0.55; }
    .house-dial-ring .on { opacity: 1; }
    .house-dial-ring .now { fill: var(--text); stroke: var(--surface); stroke-width: 4; }
    .house-dial-ring .mark { fill: var(--muted); font-size: 11px; font-weight: 600; text-anchor: middle; dominant-baseline: middle; }
    .house-dial-middle { position: relative; display: flex; flex-direction: column; align-items: center; gap: 1cqmin; text-align: center; }
    /* The number fills about two thirds of the ring and no more: a display
       may draw its text larger than asked (the tablet does, by 15%), and a
       look may set its digits in a wider face. */
    .house-dial-middle .house-figure { font-size: 19cqmin; }
    /* The words under the number sit in the dial's opening at the bottom,
       clear of the ring, where there is room for two lines of them; inside
       the ring there was not, once the text was drawn larger. */
    .house-dial-word { position: absolute; left: 50%; top: calc(50% + 31cqmin); transform: translateX(-50%); width: max-content; max-width: 62cqmin; color: var(--muted); font-size: max(0.7rem, 4.6cqmin); line-height: 1.2; text-align: center; }
    .house-state { display: inline-flex; align-items: center; gap: 0.4em; font-size: max(0.9rem, 7.5cqmin); font-weight: 600; }
    .house-state .icon { width: 1.1em; height: 1.1em; }
    .house-state.heating { color: var(--peach); }
    .house-state.cooling { color: var(--blue); }
    .house-state.idle { color: var(--muted); }
    .maximized .house-dial { flex: none; height: 46cqh; }

    .house-strip { display: block; width: 100%; height: max(0.8rem, 9cqh); margin-top: auto; }
    .house-strip .track { fill: var(--overlay); }
    .house-strip .heat { fill: var(--peach); }
    .house-strip .cool { fill: var(--blue); }
    .house-strip-ends { display: flex; justify-content: space-between; margin-top: 0.25rem; color: var(--muted); font-size: 0.72rem; }
    .house-note { margin-top: 1rem; padding: 0.7rem 0.9rem; border: 1px solid var(--line); border-radius: 0.8rem; color: var(--muted); font-size: 0.85rem; }
  `;

  registerWidget("house-temperature", {
    name: "Thermostat",
    description: "How warm the house is, as a dial: where it heats, where it cools and where it is now. Fill the screen for the last day and a half and what the thermostat is set to.",
    accent: "var(--peach)",
    title: "Inside",
    size: [4, 5],
    settings: [SOURCE],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, number, chart, notice }) {
      let was = null;
      let hours = 24;
      const draw = async () => {
        const data = await load(settings.source);
        // The moment the heating or cooling comes on or goes off is worth a glance.
        if (was && was !== data.state) notice();
        was = data.state;
        const wrap = element("div", "house");
        const face = element("div", "house-dial");
        const middle = element("div", "house-dial-middle");
        const figure = element("div", "house-figure");
        figure.append(number("temperature", data.temperature, { format: tenth }), element("small", "house-degree", "°"));
        const state = element("div", `house-state ${data.state}`);
        state.append(icon(STATE_ICONS[data.state] ?? "circle-pause"), STATE_WORDS[data.state] ?? "Idle");
        middle.append(state, figure);
        face.append(dial(data), middle, element("div", "house-dial-word", doing(data)));
        wrap.append(face);
        if (!maximized) return body.replaceChildren(wrap);
        const past = data.history;
        const from = past.times.findIndex((time) => time >= Date.now() / 1000 - hours * 3600);
        const [times, values] = from < 0 ? [[], []] : [past.times.slice(from), past.temperature.slice(from)];
        wrap.append(
          choice(
            [
              [6, "6 hours"],
              [24, "A day"],
              [36, "All of it"],
            ],
            hours,
            (picked) => {
              hours = picked;
              draw().catch(() => {});
            }
          )
        );
        if (times.length > 1) {
          wrap.append(chart("temperature", { x: times, axes: true, window: `${hours}h`, series: [{ label: "Inside", unit: `°${data.unit}`, values, colour: "peach", fill: true }] }));
        } else {
          wrap.append(element("p", "muted", FILLING));
        }
        wrap.append(
          facts([
            ["Set to", { off: "Off", heat: "Heat", cool: "Cool", auto: "Heat and cool" }[data.mode]],
            ["Heats below", degrees(heatsBelow(data)) || undefined],
            ["Cools above", degrees(coolsAbove(data)) || undefined],
            ["Fan", data.fan_running ? "Running" : data.fan === "on" ? "On" : "With the system"],
            ["Humidity", data.humidity == null ? undefined : `${Math.round(data.humidity)}%`],
            ["Thermostat", data.name],
          ])
        );
        if (data.note) wrap.append(element("div", "house-note", data.note));
        body.replaceChildren(wrap);
      };
      refresh(30, draw);
    },
  });

  registerWidget("house-day", {
    name: "Inside and outside today",
    description: "The temperature in the house against the weather outside, hour by hour today. Fill the screen for the figures behind it.",
    accent: "var(--blue)",
    title: "Today, inside and out",
    size: [8, 5],
    settings: [SOURCE, WEATHER],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, chart }) {
      refresh(60, async () => {
        const data = await load(settings.source);
        const out = await outside(load, settings, data.unit);
        const wrap = element("div", "house");
        const now = Date.now() / 1000;
        const past = data.history;
        if (out && out.hours.length) {
          // Each hour's weather, with the house's own average for that hour
          // wherever the server was watching, and this moment at the end.
          const inside = out.hours.map((hour) => {
            const seen = past.temperature.filter((value, at) => value != null && past.times[at] >= hour.time && past.times[at] < hour.time + 3600);
            return seen.length ? seen.reduce((sum, value) => sum + value, 0) / seen.length : null;
          });
          const gap = data.temperature - out.now;
          // The line the system is holding against the weather: where it heats
          // when it is colder out, where it cools when it is hotter.
          const held = gap >= 0 ? heatsBelow(data) : coolsAbove(data);
          const edge = held == null ? [] : [{ label: gap >= 0 ? "Heats below" : "Cools above", unit: `°${data.unit}`, values: [...out.hours.map(() => held), held], colour: "muted" }];
          const under = element("div", "house-under");
          under.append(
            element("strong", "", `${degrees(out.now)} outside`),
            ", ",
            element("span", gap >= 0 ? "warmer" : "cooler", `${Math.abs(Math.round(gap))}° ${gap >= 0 ? "warmer" : "cooler"} inside`)
          );
          wrap.append(
            under,
            chart("day", {
              x: [...out.hours.map((hour) => hour.time), now],
              axes: true,
              series: [
                ...edge,
                { label: "Inside", unit: `°${data.unit}`, values: [...inside, data.temperature], colour: "peach" },
                { label: "Outside", unit: `°${data.unit}`, values: [...out.hours.map((hour) => hour.value), out.now], colour: "blue", fill: true },
              ],
            })
          );
        } else if (past.times.length > 1) {
          wrap.append(chart("day", { x: past.times, axes: true, series: [{ label: "Inside", unit: `°${data.unit}`, values: past.temperature, colour: "peach", fill: true }] }));
        } else {
          wrap.append(element("p", "muted", FILLING));
        }
        if (maximized && out) {
          wrap.append(
            facts([
              ["Inside", `${data.temperature.toFixed(1)}°`],
              ["Outside", `${out.now.toFixed(1)}°`],
              ["Feels like", out.feels == null ? undefined : degrees(out.feels)],
              ["High today", degrees(out.high) || undefined],
              ["Low today", degrees(out.low) || undefined],
            ])
          );
        }
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("house-humidity", {
    name: "Indoor humidity",
    description: "How damp the air in the house is, on a ring with the comfortable stretch marked. Fill the screen for the last day and a half.",
    accent: "var(--blue)",
    title: "Humidity",
    size: [3, 3],
    settings: [SOURCE],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, number, chart }) {
      refresh(30, async () => {
        const data = await load(settings.source);
        const wrap = element("div", "house");
        const word = data.humidity == null ? "Not reported" : data.humidity < DRY ? "Dry" : data.humidity > DAMP ? "Damp" : "Comfortable";
        const face = element("div", "house-dial");
        const middle = element("div", "house-dial-middle");
        const figure = element("div", "house-figure");
        figure.append(number("humidity", data.humidity ?? 0, { format: whole }), element("small", "", "%"));
        middle.append(figure);
        face.append(ring(data.humidity), middle, element("div", "house-dial-word", word));
        wrap.append(face);
        if (!maximized) return body.replaceChildren(wrap);
        const past = data.history;
        if (past.times.length > 1) {
          wrap.append(chart("humidity", { x: past.times, axes: true, series: [{ label: "Humidity", unit: "%", values: past.humidity, colour: "blue", fill: true }] }));
        } else {
          wrap.append(element("p", "muted", FILLING));
        }
        wrap.append(facts([["Comfortable between", `${DRY}% and ${DAMP}%`]]));
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("house-system", {
    name: "Heating and cooling time",
    description: "How long the heating and cooling have run today and yesterday, with a strip of the last day showing when. Fill the screen for the chart.",
    accent: "var(--peach)",
    title: "Heating today",
    size: [5, 3],
    settings: [SOURCE],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, chart, setTitle }) {
      refresh(30, async () => {
        const data = await load(settings.source);
        const wrap = element("div", "house");
        const { today, yesterday } = data.ran;
        // In summer the same tile counts the cooling.
        const which = today.cooling > today.heating ? "cooling" : "heating";
        setTitle(which === "cooling" ? "Cooling today" : "Heating today");
        // The watcher only knows what it has seen since the server started.
        const midnight = new Date().setHours(0, 0, 0, 0) / 1000;
        const sawAllDay = data.since <= midnight;
        const since = new Date(data.since * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const figure = element("div", "house-figure", lasting(today[which]));
        const under = element("div", "house-under", sawAllDay ? `${lasting(yesterday[which])} yesterday` : `Counted since ${since}, when the server started`);
        wrap.append(figure, under);
        const past = data.history;
        const now = Date.now() / 1000;
        if (!maximized) {
          const ends = element("div", "house-strip-ends");
          ends.append(element("span", "", "24 hours ago"), element("span", "", "Now"));
          wrap.append(strip(past, now), ends);
          return body.replaceChildren(wrap);
        }
        if (past.times.length > 1) {
          const running = past.heating.map((share, at) => Math.round(100 * Math.max(share, past.cooling[at])));
          wrap.append(element("h3", "", "How much of each five minutes it ran"), chart("running", { x: past.times, axes: true, range: [0, 100], series: [{ label: "Running", unit: "%", values: running, colour: "peach", fill: true }] }));
        } else {
          wrap.append(element("p", "muted", FILLING));
        }
        // Further back than the server's memory goes: each day's share of
        // running, from the history the server keeps, as hours.
        const days = await pastDays(settings.source, which, 14);
        if (days && days.values.some((value) => value != null)) {
          wrap.append(
            element("h3", "", `Hours of ${which} each day`),
            chart("days", { x: days.times, axes: true, every: DAY, window: "14d", series: [{ label: which === "cooling" ? "Cooling" : "Heating", bars: true, unit: " h", values: days.values.map((share) => (share == null ? null : Math.round(share * 240) / 10)), colour: which === "cooling" ? "blue" : "peach", fill: true }] })
          );
        }
        wrap.append(
          facts([
            ["Now", STATE_WORDS[data.state]],
            ["Heating today", lasting(today.heating)],
            ["Cooling today", today.cooling ? lasting(today.cooling) : undefined],
            ["Heating yesterday", sawAllDay ? lasting(yesterday.heating) : undefined],
            ["Cooling yesterday", sawAllDay && yesterday.cooling ? lasting(yesterday.cooling) : undefined],
          ])
        );
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("house-outside", {
    name: "Outside the house",
    description: "The temperature outside against the temperature inside. Fill the screen for today's high and low.",
    accent: "var(--blue)",
    title: "Outside",
    size: [4, 3],
    settings: [SOURCE, WEATHER],
    styles: STYLES,
    render({ body, settings, refresh, load, maximized, number, chart }) {
      refresh(300, async () => {
        const data = await load(settings.source);
        const out = await outside(load, settings, data.unit);
        if (!out) throw new Error("The weather is not answering");
        const wrap = element("div", "house");
        const figure = element("div", "house-figure");
        figure.append(number("outside", out.now, { format: whole }), element("small", "house-degree", "°"));
        const gap = Math.round(data.temperature - out.now);
        const under = element("div", "house-under");
        under.append(element("span", gap >= 0 ? "warmer" : "cooler", `${Math.abs(gap)}° ${gap >= 0 ? "warmer" : "cooler"} inside`), out.feels == null ? "" : `, feels like ${degrees(out.feels)}`);
        wrap.append(figure, under);
        const values = [...out.hours.map((hour) => hour.value), out.now];
        if (!maximized) {
          if (values.length > 2) wrap.append(sparkline(values));
          return body.replaceChildren(wrap);
        }
        if (values.length > 2) {
          wrap.append(chart("outside", { x: [...out.hours.map((hour) => hour.time), Date.now() / 1000], axes: true, series: [{ label: "Outside", unit: `°${data.unit}`, values, colour: "blue", fill: true }] }));
        }
        wrap.append(
          facts([
            ["Feels like", out.feels == null ? undefined : degrees(out.feels)],
            ["High today", degrees(out.high) || undefined],
            ["Low today", degrees(out.low) || undefined],
            ["Inside", `${data.temperature.toFixed(1)}°`],
          ])
        );
        body.replaceChildren(wrap);
      });
    },
  });
}
