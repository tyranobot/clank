"use strict";
// Outdoors: air quality from the "air_quality" source, and the sun from the
// "weather" and "sun_days" sources (all Open-Meteo). Each uses the device's
// location when it will give one, and the place in the config otherwise.
// The tiles are the glance. Filling the screen, the air shows the days ahead
// as a chart, every pollutant and every day, and the sun shows its times, the
// length of the days and the fortnight ahead; each of those opens its own page.
{
  // US AQI bands: [highest value, word, palette colour, advice].
  const AQI_BANDS = [
    [50, "Good", "green", "Air quality is satisfactory."],
    [100, "Moderate", "yellow", "Unusually sensitive people should take it easy outdoors."],
    [150, "Unhealthy for sensitive groups", "peach", "Sensitive groups should limit long exertion outdoors."],
    [200, "Unhealthy", "red", "Everyone should limit long exertion outdoors."],
    [300, "Very unhealthy", "mauve", "Avoid long exertion outdoors."],
    [Infinity, "Hazardous", "maroon", "Stay indoors if you can."],
  ];
  const band = (aqi) => AQI_BANDS.find(([limit]) => aqi <= limit);

  // What the index is made of: [key in the data, short name, full name, what
  // it is and where it comes from, what it does to people].
  const POLLUTANTS = [
    ["pm2_5", "PM2.5", "Fine particles", "Particles smaller than 2.5 micrometers, mostly from smoke, exhaust and burning fuel.", "Small enough to reach deep into the lungs and the blood. The pollutant that most often sets the index."],
    ["pm10", "PM10", "Coarse particles", "Dust, pollen and grit from roads, building sites and fields, up to 10 micrometers across.", "Irritates the nose, throat and airways, and makes asthma worse."],
    ["ozone", "Ozone", "Ozone", "Forms when sunlight acts on fumes from traffic and industry, so it is highest on hot, sunny afternoons.", "Makes deep breaths hurt and sets off asthma. Exercise early or late on a high day."],
    ["nitrogen_dioxide", "NO2", "Nitrogen dioxide", "Comes from engines and power plants; highest beside busy roads at rush hour.", "Inflames the airways and leaves them more open to infection."],
    ["sulphur_dioxide", "SO2", "Sulphur dioxide", "Comes from burning coal and oil, and from heavy industry.", "Tightens the airways within minutes, most of all for people with asthma."],
    ["carbon_monoxide", "CO", "Carbon monoxide", "Comes from engines and fires that burn without enough air. Outdoors it is rarely high.", "Lowers how much oxygen the blood can carry."],
  ];

  const hourFormat = new Intl.DateTimeFormat([], { hour: "numeric" });
  const weekdayFormat = new Intl.DateTimeFormat([], { weekday: "long" });

  // How much of the forecast the air's charts may show: [hours, label].
  const AIR_RANGES = [["24", "Today"], ["72", "3 days"], ["120", "5 days"]];

  // The hourly air forecast as one object per hour that has a reading.
  function airHours(data) {
    const { time, us_aqi: index } = data.hourly;
    return time
      .map((moment, at) => ({ moment, at, when: new Date(moment), day: moment.slice(0, 10), aqi: index[at] }))
      .filter((hour) => typeof hour.aqi === "number");
  }

  // A figure in the colour of its band.
  function bandFigure(aqi) {
    const node = element("span", "", String(Math.round(aqi)));
    node.style.color = `var(--${band(aqi)[2]})`;
    return node;
  }

  function airDayName(day, today) {
    return day === today ? "Today" : weekdayFormat.format(new Date(`${day}T12:00`));
  }

  // One pollutant in full: what a tap on it opens.
  function pollutantPage(data, [key, short, name, what, harm], chart) {
    return (content) => {
      const hours = data.hourly.time.map((moment, at) => ({ when: new Date(moment), day: moment.slice(0, 10), level: data.hourly[key]?.[at], index: data.hourly[`us_aqi_${key}`]?.[at] }));
      const known = hours.filter((hour) => typeof hour.level === "number");
      const today = data.current.time.slice(0, 10);
      const unit = data.current_units?.[key] ?? "";
      const now = hours[data.hourly.time.indexOf(data.current.time)] ?? known[0];
      const amount = (value) => `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`.trim();
      const peakOf = (list) => list.reduce((most, hour) => (hour.level > most.level ? hour : most), list[0]);
      let range = "24";
      const fill = () => {
        const shown = known.slice(0, Number(range));
        const todays = known.filter((hour) => hour.day === today);
        const top = todays.length ? peakOf(todays) : null;
        const ahead = known.length ? peakOf(known) : null;
        const ownBand = typeof now?.index === "number" ? band(now.index) : null;
        const picker = choice(AIR_RANGES, range, (picked) => {
          range = picked;
          fill();
        });
        const graph = chart(`pollutant-${key}`, {
          x: shown.map((hour) => hour.when / 1000),
          axes: true,
          measure: unit ? `${name} (${unit})` : name,
          series: [{ label: name, values: shown.map((hour) => hour.level), colour: ownBand?.[2] ?? "accent", fill: true }],
        });
        graph.classList.add("aqi-page-chart");
        content.replaceChildren(
          facts([
            ["Now", typeof data.current[key] === "number" ? amount(data.current[key]) : undefined],
            ["Its own index", typeof now?.index === "number" ? bandFigure(now.index) : undefined],
            ["Which is", ownBand?.[1]],
            ["Today's peak", top ? `${amount(top.level)} at ${hourFormat.format(top.when)}` : undefined],
            ["Highest in 5 days", ahead ? `${amount(ahead.level)}, ${airDayName(ahead.day, today)}` : undefined],
          ]),
          element("p", "aqi-about", `${what} ${harm}`),
          element("p", "aqi-about", ownBand ? `At this level: ${ownBand[3]}` : ""),
          picker,
          element("p", "aqi-about", `${short} in the air, in ${unit}`),
          graph
        );
      };
      fill();
    };
  }

  // One day of air in full: what a tap on a day opens.
  function airDayPage(data, day, chart) {
    return (content) => {
      const hours = airHours(data).filter((hour) => hour.day === day);
      if (!hours.length) return content.append(message("No forecast for this day yet"));
      const worst = hours.reduce((most, hour) => (hour.aqi > most.aqi ? hour : most), hours[0]);
      // The cleanest air while people are up and about.
      const waking = hours.filter((hour) => hour.when.getHours() >= 7 && hour.when.getHours() <= 21);
      const best = (waking.length ? waking : hours).reduce((least, hour) => (hour.aqi < least.aqi ? hour : least));
      const mean = hours.reduce((sum, hour) => sum + hour.aqi, 0) / hours.length;
      // Which pollutant's own index is highest at the day's worst hour.
      const behind = POLLUTANTS.map(([key, , name]) => [name, data.hourly[`us_aqi_${key}`]?.[worst.at]])
        .filter(([, value]) => typeof value === "number")
        .sort(([, a], [, b]) => b - a)[0];
      const graph = chart(`air-day-${day}`, {
        x: hours.map((hour) => hour.when / 1000),
        axes: true,
        measure: "Air quality index",
        series: [{ label: "Air quality index", values: hours.map((hour) => hour.aqi), colour: band(worst.aqi)[2], fill: true }],
      });
      graph.classList.add("aqi-page-chart");
      const strip = element("div", "aqi-hours");
      for (const hour of hours) {
        const cell = element("div", "aqi-hour");
        const value = element("div", "aqi-hour-value");
        value.append(bandFigure(hour.aqi));
        cell.append(element("div", "aqi-hour-time", hourFormat.format(hour.when)), value);
        strip.append(cell);
      }
      content.append(
        facts([
          ["Worst", bandFigure(worst.aqi)],
          ["At", hourFormat.format(worst.when)],
          ["Which is", band(worst.aqi)[1]],
          ["Mostly from", behind?.[0]],
          ["Cleanest by day", `${Math.round(best.aqi)} at ${hourFormat.format(best.when)}`],
          ["Average", String(Math.round(mean))],
        ]),
        element("p", "aqi-about", `At its worst: ${band(worst.aqi)[3]}`),
        graph,
        strip
      );
    };
  }

  registerWidget("air-quality", {
    name: "Air quality",
    description: "The US air quality index where you are, with the main pollutants.",
    accent: "var(--green)",
    title: "Air quality",
    size: [6, 4],
    settings: [PLACE_SETTING],
    styles: `
      .aqi { display: flex; flex-direction: column; justify-content: center; gap: 0.6rem; height: 100%; }
      .aqi-top { display: flex; align-items: baseline; gap: 1rem; }
      .aqi-figure { font-size: min(42cqh, 24cqw); font-weight: 300; line-height: 1; }
      .aqi-word { font-size: max(1rem, min(11cqh, 5.5cqw)); font-weight: 500; }
      .aqi-advice { color: var(--muted); font-size: max(0.85rem, min(7cqh, 3.4cqw)); }
      .aqi-scale { position: relative; display: flex; flex: none; gap: 3px; height: 0.5rem; margin: 0.4rem 0; }
      .aqi-scale span { flex: 1; border-radius: 0.25rem; opacity: 0.85; }
      .aqi-marker { position: absolute; top: -0.35rem; width: 0.3rem; height: 1.2rem; border-radius: 0.15rem; background: var(--text); transform: translateX(-50%); }
      .aqi-parts { display: flex; flex-wrap: wrap; gap: 0.4rem 1.6rem; color: var(--muted); font-size: max(0.85rem, min(6.5cqh, 3.2cqw)); }
      .aqi-parts b { color: var(--text); font-weight: 500; }
      .aqi-full { display: flex; flex-direction: column; gap: 0.9rem; min-height: 100%; }
      .aqi-full .aqi-figure { font-size: min(11cqh, 12cqw); }
      .aqi-full .aqi-word { font-size: 1.4rem; }
      .aqi-full .aqi-advice { font-size: 1rem; }
      .aqi-full .kit-chart { flex: none; height: max(10rem, 22cqh); }
      .aqi-heading { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
      .aqi-columns { display: grid; grid-template-columns: 1fr 1fr; gap: 0.4rem 2.4rem; }
      @container (max-width: 44rem) { .aqi-columns { grid-template-columns: 1fr; } }
      .aqi-columns .aqi-heading { margin-bottom: 0.5rem; }
      .aqi-about { margin: 0; color: var(--muted); }
      .aqi-about:empty { display: none; }
      .aqi-page-chart { height: 13rem; }
      .aqi-hours { display: flex; gap: 0.3rem; overflow-x: auto; padding-bottom: 0.4rem; }
      .aqi-hour { flex: none; width: 3.4rem; padding: 0.5rem 0; border-radius: 0.8rem; background: var(--bg); text-align: center; }
      .aqi-hour-time { color: var(--muted); font-size: 0.75rem; }
      .aqi-hour-value { font-weight: 600; }
    `,
    render({ body, settings, refresh, load, maximized, number, chart, notice, detail }) {
      // The band the air was in when last drawn, to tell when it gets worse.
      let lastBand = null;
      // How far ahead the full-screen chart looks; a tap on a range draws again.
      let range = "24";
      const draw = async () => {
        const data = await load("air_quality", await placeFor(settings));
        const current = data.current;
        if (!current || typeof current.us_aqi !== "number") throw new Error("No air quality reading for this place");
        const aqi = Math.round(current.us_aqi);
        const [, word, colour, advice] = band(aqi);

        const top = element("div", "aqi-top");
        const figure = element("div", "aqi-figure");
        figure.style.color = `var(--${colour})`;
        figure.append(number("aqi", aqi));
        top.append(figure, element("div", "aqi-word", word));
        // Air that has moved into a worse band is worth a glance.
        const bandNow = AQI_BANDS.findIndex(([limit]) => aqi <= limit);
        if (lastBand !== null && bandNow > lastBand) notice();
        lastBand = bandNow;

        // Six equal bands, 0 to 300; the marker sits where today's reading falls.
        const scale = element("div", "aqi-scale");
        for (const [, , bandColour] of AQI_BANDS) {
          const part = element("span");
          part.style.background = `var(--${bandColour})`;
          scale.append(part);
        }
        const marker = element("div", "aqi-marker");
        marker.style.left = `${Math.min(aqi, 300) / 3}%`;
        scale.append(marker);

        const units = data.current_units || {};
        if (!maximized) {
          const parts = element("div", "aqi-parts");
          for (const [key, label] of POLLUTANTS.slice(0, 4)) {
            if (typeof current[key] !== "number") continue;
            const item = element("span", "", `${label} `);
            item.append(element("b", "", `${Math.round(current[key])} ${units[key] || ""}`.trim()));
            parts.append(item);
          }
          const wrap = element("div", "aqi");
          wrap.append(top, scale, element("div", "aqi-advice", advice), parts);
          return body.replaceChildren(wrap);
        }

        // Filling the screen: the index over the days ahead, then every
        // pollutant and every day, each of which opens.
        const full = element("div", "aqi-full");
        full.append(top, scale, element("div", "aqi-advice", advice));
        const hours = data.hourly?.us_aqi ? airHours(data) : [];
        const today = current.time.slice(0, 10);
        if (hours.length > 1) {
          const shown = hours.slice(0, Number(range));
          const picker = choice(AIR_RANGES, range, (picked) => {
            range = picked;
            draw().catch(() => {});
          });
          const worst = Math.max(...shown.map((hour) => hour.aqi));
          full.append(
            picker,
            chart("index", { x: shown.map((hour) => hour.when / 1000), axes: true, measure: "Air quality index", series: [{ label: "Air quality index", values: shown.map((hour) => hour.aqi), colour: band(worst)[2], fill: true }] })
          );
        }

        const columns = element("div", "aqi-columns");
        const made = element("div");
        made.append(element("div", "aqi-heading", "What is in the air"));
        const at = data.hourly?.time?.indexOf(current.time) ?? -1;
        for (const pollutant of POLLUTANTS) {
          const [key, short, name] = pollutant;
          if (typeof current[key] !== "number") continue;
          const own = data.hourly?.[`us_aqi_${key}`]?.[at];
          made.append(
            listRow({
              figure: typeof own === "number" ? bandFigure(own) : short,
              main: name === short ? name : `${name} (${short})`,
              aside: `${current[key] >= 10 ? Math.round(current[key]) : current[key].toFixed(1)} ${units[key] || ""}`.trim(),
              onTap: () => detail(name, pollutantPage(data, pollutant, chart)),
            })
          );
        }
        const ahead = element("div");
        ahead.append(element("div", "aqi-heading", "The days ahead"));
        for (const day of [...new Set(hours.map((hour) => hour.day))]) {
          const those = hours.filter((hour) => hour.day === day);
          const worst = those.reduce((most, hour) => (hour.aqi > most.aqi ? hour : most), those[0]);
          ahead.append(
            listRow({
              figure: bandFigure(worst.aqi),
              main: `${airDayName(day, today)} · ${band(worst.aqi)[1]}`,
              aside: `worst at ${hourFormat.format(worst.when)}`,
              onTap: () => detail(`${airDayName(day, today)}'s air`, airDayPage(data, day, chart)),
            })
          );
        }
        columns.append(made, ahead);
        full.append(columns);
        body.replaceChildren(full);
      };
      refresh(900, draw);
    },
  });

  // ---- The sun ----
  //
  // Open-Meteo gives each day's sunrise and sunset, written as the time on a
  // clock in that place. Twilight, solar noon and the sun's height are worked
  // out here from the place's latitude and longitude, by the usual sunrise
  // equation. To keep the two in step whatever zone the device is in, every
  // moment is held as "wall time": the place's clock reading, as if it were UTC.

  const wallTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  const wallDate = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const wallShortDay = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric", timeZone: "UTC" });
  const wallMonthDay = new Intl.DateTimeFormat([], { month: "long", day: "numeric", timeZone: "UTC" });
  const fromWall = (text) => Date.parse(`${text.length === 10 ? `${text}T12:00` : text}Z`);
  const clock = (wall) => (wall == null ? undefined : wallTime.format(new Date(wall)));
  // A wall time as the moment a chart, which draws in the device's zone, shows as that reading.
  const forChart = (wall) => (wall + new Date(wall).getTimezoneOffset() * 60000) / 1000;

  const RADIANS = Math.PI / 180;
  const DAY_MS = 86400000;
  // How far below the horizon the sun's centre is at each event, in degrees.
  const RISING = -0.833;
  const CIVIL = -6;
  const NAUTICAL = -12;
  const ASTRONOMICAL = -18;

  // The sun on one calendar day at a place: when it crosses the meridian
  // (in real time, milliseconds), and how far north or south of the equator it stands.
  function sunOn(day, longitude) {
    const [year, month, date] = day.split("-").map(Number);
    const days = Math.round(Date.UTC(year, month - 1, date, 12) / DAY_MS + 2440587.5 - 2451545) - longitude / 360;
    const anomaly = ((357.5291 + 0.98560028 * days) % 360) * RADIANS;
    const centre = 1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly);
    const ecliptic = (((anomaly / RADIANS + centre + 180 + 102.9372) % 360) + 360) % 360 * RADIANS;
    const transit = 2451545 + days + 0.0053 * Math.sin(anomaly) - 0.0069 * Math.sin(2 * ecliptic);
    return { noon: (transit - 2440587.5) * DAY_MS, tilt: Math.asin(Math.sin(ecliptic) * Math.sin(23.4397 * RADIANS)) };
  }

  // How long before and after noon the sun stands at `height` degrees, in
  // milliseconds; undefined where it never gets there that day.
  function reach({ tilt }, latitude, height) {
    const where = latitude * RADIANS;
    const cosine = (Math.sin(height * RADIANS) - Math.sin(where) * Math.sin(tilt)) / (Math.cos(where) * Math.cos(tilt));
    if (cosine < -1 || cosine > 1) return undefined;
    return (Math.acos(cosine) / (2 * Math.PI)) * DAY_MS;
  }

  // The sun's height above the horizon at a real moment, in degrees.
  function heightAt(sun, latitude, moment) {
    const where = latitude * RADIANS;
    const turn = ((moment - sun.noon) / DAY_MS) * 2 * Math.PI;
    return Math.asin(Math.sin(where) * Math.sin(sun.tilt) + Math.cos(where) * Math.cos(sun.tilt) * Math.cos(turn)) / RADIANS;
  }

  // "9 h 43 min" from a number of seconds.
  function span(seconds) {
    const minutes = Math.round(seconds / 60);
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }

  // How a day's light compares with the day before: "2 min 5 s shorter".
  function against(seconds) {
    const size = Math.abs(Math.round(seconds));
    if (size < 1) return "the same";
    const text = size >= 60 ? `${Math.floor(size / 60)} min ${size % 60} s` : `${size} s`;
    return `${text} ${seconds > 0 ? "longer" : "shorter"}`;
  }

  // Everything known about each day in the "sun_days" source, times as wall time.
  function sunDays(data) {
    const { daily, latitude, longitude } = data;
    const shift = (data.utc_offset_seconds ?? 0) * 1000;
    return daily.time.map((day, index) => {
      const sun = sunOn(day, longitude);
      const edge = (height, side) => {
        const half = reach(sun, latitude, height);
        return half == null ? undefined : sun.noon + side * half + shift;
      };
      return {
        day,
        sun,
        latitude,
        shift,
        sunrise: fromWall(daily.sunrise[index]),
        sunset: fromWall(daily.sunset[index]),
        light: daily.daylight_duration?.[index],
        change: index > 0 && daily.daylight_duration ? daily.daylight_duration[index] - daily.daylight_duration[index - 1] : undefined,
        sunshine: daily.sunshine_duration?.[index],
        uv: daily.uv_index_max?.[index],
        noon: sun.noon + shift,
        highest: heightAt(sun, latitude, sun.noon),
        dawn: { civil: edge(CIVIL, -1), nautical: edge(NAUTICAL, -1), astronomical: edge(ASTRONOMICAL, -1) },
        dusk: { civil: edge(CIVIL, 1), nautical: edge(NAUTICAL, 1), astronomical: edge(ASTRONOMICAL, 1) },
      };
    });
  }

  // One day of sun in full: what a tap on a day opens.
  function sunDayPage(entry, today, chart, ask) {
    return (content) => {
      const start = fromWall(`${entry.day}T00:00`);
      // The sun's height every ten minutes of the day, against the horizon.
      const moments = Array.from({ length: 145 }, (_, step) => start + step * 600000);
      const graph = chart(`sun-day-${entry.day}`, {
        x: moments.map(forChart),
        axes: true,
        series: [
          { label: "Height of the sun", unit: "°", values: moments.map((wall) => heightAt(entry.sun, entry.latitude, wall - entry.shift)), colour: "peach", fill: true },
          { label: "Horizon", values: moments.map(() => 0), colour: "overlay" },
        ],
      });
      graph.classList.add("sun-page-chart");
      content.append(
        facts([
          ["Sunrise", clock(entry.sunrise)],
          ["Solar noon", clock(entry.noon)],
          ["Sunset", clock(entry.sunset)],
          ["Daylight", entry.light == null ? undefined : span(entry.light)],
          ["Than the day before", entry.change == null ? undefined : against(entry.change)],
          ["Sun at its highest", `${Math.round(entry.highest)}° up`],
          [entry.day < today ? "Sunshine" : "Sunshine expected", entry.sunshine == null ? undefined : span(entry.sunshine)],
          ["Strongest UV", entry.uv == null ? undefined : entry.uv.toFixed(1)],
        ]),
        element("div", "sun-heading", "Twilight"),
        facts([
          ["Night ends", clock(entry.dawn.astronomical)],
          ["Horizon shows at sea", clock(entry.dawn.nautical)],
          ["First light", clock(entry.dawn.civil)],
          ["Last light", clock(entry.dusk.civil)],
          ["Horizon fades at sea", clock(entry.dusk.nautical)],
          ["Night falls", clock(entry.dusk.astronomical)],
        ]),
        element("div", "sun-heading", "The sun's height through the day, in degrees"),
        graph
      );
      if (entry.sunrise + DAY_MS > Date.now() + entry.shift) {
        const what = `${wallDate.format(new Date(entry.sunrise))} at ${clock(entry.sunrise)}`;
        const buttons = element("div", "button-row");
        buttons.append(actionButton("Wake me at sunrise", () => ask(`Set an alarm for sunrise on ${what}`)));
        content.append(buttons);
      }
    };
  }

  // The sun's path as an arc from sunrise to sunset, with where it is now.
  function sunArc(progress) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 200 90");
    svg.setAttribute("class", "sun-arc");
    const horizon = document.createElementNS(ns, "path");
    horizon.setAttribute("d", "M4 80h192");
    horizon.setAttribute("class", "sun-horizon");
    const arc = document.createElementNS(ns, "path");
    arc.setAttribute("d", "M20 80A80 70 0 0 1 180 80");
    arc.setAttribute("class", "sun-path");
    svg.append(horizon, arc);
    if (progress >= 0 && progress <= 1) {
      const angle = Math.PI * (1 - progress);
      const dot = document.createElementNS(ns, "circle");
      dot.setAttribute("cx", String(100 + 80 * Math.cos(angle)));
      dot.setAttribute("cy", String(80 - 70 * Math.sin(angle)));
      dot.setAttribute("r", "7");
      dot.setAttribute("class", "sun-dot");
      svg.append(dot);
    }
    return svg;
  }

  // What the full-screen chart of day length may cover.
  const SUN_RANGES = [["weeks", "These weeks"], ["year", "The year"]];

  registerWidget("sun", {
    name: "Sunrise and sunset",
    description: "Today's sunrise, sunset and length of day, with the sun's place in the sky.",
    accent: "var(--peach)",
    title: "The sun today",
    size: [6, 4],
    settings: [PLACE_SETTING],
    styles: `
      .sun { display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 0.6rem; height: 100%; }
      .sun-arc { width: min(100%, 70cqh * 2.2); max-height: 50cqh; overflow: visible; }
      .sun-horizon { stroke: var(--line); stroke-width: 1.5; fill: none; }
      .sun-path { stroke: var(--accent); stroke-width: 1.5; stroke-dasharray: 4 5; fill: none; opacity: 0.6; }
      .sun-dot { fill: var(--accent); }
      .sun-times { display: flex; justify-content: space-around; width: 100%; text-align: center; }
      .sun-time { font-size: min(16cqh, 8cqw); font-weight: 400; line-height: 1.1; }
      .sun-label { color: var(--muted); font-size: max(0.85rem, min(6.5cqh, 3.2cqw)); text-transform: uppercase; letter-spacing: 0.08em; }
      .sun-note { color: var(--muted); font-size: max(0.85rem, min(6.5cqh, 3.2cqw)); }
      .sun-full { display: flex; flex-direction: column; gap: 1rem; min-height: 100%; }
      .sun-now { display: flex; align-items: center; gap: 2rem; }
      .sun-now .sun { flex: 1; height: auto; min-width: 0; }
      .sun-now .sun-arc { width: min(100%, 24rem); max-height: 9rem; }
      .sun-now .sun-time { font-size: 2rem; }
      .sun-now .sun-label, .sun-now .sun-note { font-size: 0.9rem; }
      .sun-now .facts { flex: 1; }
      @container (max-width: 44rem) { .sun-now { flex-direction: column; align-items: stretch; } }
      .sun-full .kit-chart { flex: none; height: max(10rem, 22cqh); }
      .sun-heading { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
      .sun-days { columns: 2; column-gap: 2.4rem; }
      .sun-days .list-row { break-inside: avoid; }
      @container (max-width: 44rem) { .sun-days { columns: 1; } }
      .sun-page-chart { height: 13rem; }
    `,
    render({ body, settings, refresh, load, maximized, chart, detail, ask }) {
      // Which stretch the full-screen chart of day length covers.
      let range = "weeks";
      const draw = async () => {
        const place = await placeFor(settings);
        const weather = await load("weather", place);
        const daily = weather.daily;
        if (!daily?.sunrise?.length) throw new Error("No sunrise and sunset for this place");
        const shift = (weather.utc_offset_seconds ?? 0) * 1000;
        const sunrise = fromWall(daily.sunrise[0]);
        const sunset = fromWall(daily.sunset[0]);
        const now = Date.now() + shift;
        const length = sunset - sunrise;
        const progress = (now - sunrise) / length;

        const minutes = Math.round(length / 60000);
        const dayLength = `${Math.floor(minutes / 60)} hours ${minutes % 60} minutes of daylight`;
        const left = now < sunrise ? "The sun is not up yet"
          : now < sunset ? `Sun sets in ${Math.floor((sunset - now) / 3600000)} h ${Math.round(((sunset - now) % 3600000) / 60000)} min`
          : "The sun has set";

        const times = element("div", "sun-times");
        for (const [label, when] of [["Sunrise", sunrise], ["Sunset", sunset]]) {
          const column = element("div");
          const heading = element("div", "sun-label");
          heading.append(icon(label === "Sunrise" ? "sunrise" : "sunset"), ` ${label}`);
          column.append(heading, element("div", "sun-time", clock(when)));
          times.append(column);
        }
        const wrap = element("div", "sun");
        wrap.append(sunArc(progress), times, element("div", "sun-note", `${dayLength} · ${left}`));
        if (!maximized) return body.replaceChildren(wrap);

        // Filling the screen: today's light in full, the length of the days
        // as a chart, and the fortnight ahead, each day of which opens.
        const data = await load("sun_days", place);
        if (!data.daily?.time?.length) throw new Error("No sunrise and sunset for this place");
        const days = sunDays(data);
        const todayName = daily.time[0];
        const today = days.find((entry) => entry.day === todayName) ?? days[0];
        const top = element("div", "sun-now");
        top.append(
          wrap,
          facts([
            ["First light", clock(today.dawn.civil)],
            ["Solar noon", clock(today.noon)],
            ["Last light", clock(today.dusk.civil)],
            ["Daylight", today.light == null ? undefined : span(today.light)],
            ["Than yesterday", today.change == null ? undefined : against(today.change)],
            ["Strongest UV", today.uv == null ? undefined : today.uv.toFixed(1)],
          ])
        );

        const picker = choice(SUN_RANGES, range, (picked) => {
          range = picked;
          draw().catch(() => {});
        });
        let graph;
        let caption;
        if (range === "weeks") {
          const known = days.filter((entry) => entry.light != null);
          graph = chart("light", {
            x: known.map((entry) => forChart(fromWall(entry.day))),
            axes: true,
            series: [{ label: "Hours of daylight", unit: " h", values: known.map((entry) => entry.light / 3600), colour: "peach", fill: true }],
          });
          caption = "Hours of daylight, from a week ago to two weeks ahead";
        } else {
          // Every day of this year, worked out from the latitude.
          const year = Number(todayName.slice(0, 4));
          const all = [];
          for (let moment = Date.UTC(year, 0, 1, 12); moment < Date.UTC(year + 1, 0, 1); moment += DAY_MS) {
            const name = new Date(moment).toISOString().slice(0, 10);
            const half = reach(sunOn(name, data.longitude), data.latitude, RISING);
            all.push({ moment, hours: half == null ? null : (half * 2) / 3600000 });
          }
          const lit = all.filter((entry) => entry.hours != null);
          const longest = lit.reduce((most, entry) => (entry.hours > most.hours ? entry : most), lit[0]);
          const shortest = lit.reduce((least, entry) => (entry.hours < least.hours ? entry : least), lit[0]);
          graph = chart("light", {
            x: all.map((entry) => forChart(entry.moment)),
            axes: true,
            series: [{ label: "Hours of daylight", unit: " h", values: all.map((entry) => entry.hours), colour: "peach", fill: true }],
          });
          caption = lit.length
            ? `Hours of daylight through ${year}: longest ${span(longest.hours * 3600)} on ${wallMonthDay.format(new Date(longest.moment))}, shortest ${span(shortest.hours * 3600)} on ${wallMonthDay.format(new Date(shortest.moment))}`
            : `Hours of daylight through ${year}`;
        }

        const list = element("div", "sun-days");
        for (const entry of days.filter((each) => each.day >= todayName)) {
          const name = entry.day === todayName ? "Today" : wallShortDay.format(new Date(fromWall(entry.day)));
          list.append(
            listRow({
              figure: name,
              main: `${clock(entry.sunrise)} to ${clock(entry.sunset)}`,
              aside: entry.light == null ? undefined : span(entry.light),
              onTap: () => detail(entry.day === todayName ? "The sun today" : wallDate.format(new Date(fromWall(entry.day))), sunDayPage(entry, todayName, chart, ask)),
            })
          );
        }
        const full = element("div", "sun-full");
        full.append(top, picker, element("div", "sun-heading", caption), graph, element("div", "sun-heading", "Day by day"), list);
        body.replaceChildren(full);
      };
      refresh(600, draw);
    },
  });
}
