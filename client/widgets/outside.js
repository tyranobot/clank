"use strict";
// Outdoors: air quality from the "air_quality" source, and today's sunrise and
// sunset from the "weather" source (both Open-Meteo). Each uses the device's
// location when it will give one, and the place in the config otherwise.
{
  // US AQI bands: [highest value, word, colour, advice].
  const AQI_BANDS = [
    [50, "Good", "var(--green)", "Air quality is satisfactory."],
    [100, "Moderate", "var(--yellow)", "Unusually sensitive people should take it easy outdoors."],
    [150, "Unhealthy for sensitive groups", "var(--peach)", "Sensitive groups should limit long exertion outdoors."],
    [200, "Unhealthy", "var(--red)", "Everyone should limit long exertion outdoors."],
    [300, "Very unhealthy", "var(--mauve)", "Avoid long exertion outdoors."],
    [Infinity, "Hazardous", "var(--maroon)", "Stay indoors if you can."],
  ];
  const band = (aqi) => AQI_BANDS.find(([limit]) => aqi <= limit);

  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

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
      .aqi-scale { position: relative; display: flex; gap: 3px; height: 0.5rem; margin: 0.4rem 0; }
      .aqi-scale span { flex: 1; border-radius: 0.25rem; opacity: 0.85; }
      .aqi-marker { position: absolute; top: -0.35rem; width: 0.3rem; height: 1.2rem; border-radius: 0.15rem; background: var(--text); transform: translateX(-50%); }
      .aqi-parts { display: flex; flex-wrap: wrap; gap: 0.4rem 1.6rem; color: var(--muted); font-size: max(0.85rem, min(6.5cqh, 3.2cqw)); }
      .aqi-parts b { color: var(--text); font-weight: 500; }
      .maximized .aqi { justify-content: flex-start; }
      .maximized .aqi-figure { font-size: min(18cqh, 14cqw); }
      .aqi .kit-chart { min-height: 30cqh; }
    `,
    render({ body, settings, refresh, load, maximized, number, chart, notice }) {
      // The band the air was in when last drawn, to tell when it gets worse.
      let lastBand = null;
      refresh(900, async () => {
        const data = await load("air_quality", await placeFor(settings));
        const current = data.current;
        if (!current || typeof current.us_aqi !== "number") throw new Error("No air quality reading for this place");
        const aqi = Math.round(current.us_aqi);
        const [, word, colour, advice] = band(aqi);

        const top = element("div", "aqi-top");
        const figure = element("div", "aqi-figure");
        figure.style.color = colour;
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
          part.style.background = bandColour;
          scale.append(part);
        }
        const marker = element("div", "aqi-marker");
        marker.style.left = `${Math.min(aqi, 300) / 3}%`;
        scale.append(marker);

        const units = data.current_units || {};
        const parts = element("div", "aqi-parts");
        for (const [key, label] of [["pm2_5", "PM2.5"], ["pm10", "PM10"], ["ozone", "Ozone"], ["nitrogen_dioxide", "NO2"]]) {
          if (typeof current[key] !== "number") continue;
          const item = element("span", "", `${label} `);
          item.append(element("b", "", `${Math.round(current[key])} ${units[key] || ""}`.trim()));
          parts.append(item);
        }

        const wrap = element("div", "aqi");
        wrap.append(top, scale, element("div", "aqi-advice", advice), parts);

        // Full screen: the whole of today, hour by hour, as a chart.
        if (maximized && data.hourly?.us_aqi) {
          const hours = data.hourly.time.map((time) => new Date(time).getTime() / 1000);
          wrap.append(
            element("div", "aqi-advice", "Through today"),
            chart("today", { x: hours, axes: true, series: [{ label: "Air quality index", values: data.hourly.us_aqi, colour: "accent", fill: true }] })
          );
        }
        body.replaceChildren(wrap);
      });
    },
  });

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
    `,
    render({ body, settings, refresh, load }) {
      refresh(600, async () => {
        const weather = await load("weather", await placeFor(settings));
        const daily = weather.daily;
        if (!daily?.sunrise?.length) throw new Error("No sunrise and sunset for this place");
        const sunrise = new Date(daily.sunrise[0]);
        const sunset = new Date(daily.sunset[0]);
        const now = Date.now();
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
          column.append(heading, element("div", "sun-time", timeFormat.format(when)));
          times.append(column);
        }
        const wrap = element("div", "sun");
        wrap.append(sunArc(progress), times, element("div", "sun-note", `${dayLength} · ${left}`));
        body.replaceChildren(wrap);
      });
    },
  });
}
