"use strict";
// Weather from the "weather" source (Open-Meteo). Tap for the three-day forecast.
{
  // WMO weather codes: [highest code in the group, label, icon].
  const WEATHER = [
    [0, "Clear", "sun"], [1, "Mostly clear", "partly"], [2, "Partly cloudy", "partly"], [3, "Overcast", "cloud"],
    [48, "Fog", "fog"], [57, "Drizzle", "rain"], [67, "Rain", "rain"], [77, "Snow", "snow"],
    [82, "Showers", "rain"], [86, "Snow showers", "snow"], [99, "Thunderstorm", "storm"],
  ];

  // Line-art icons on a 24 x 24 grid.
  const CLOUD = "M7 17h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6 10.5 3.3 3.3 0 0 0 7 17z";
  const SMALL_CLOUD = "M8 15h9a3.5 3.5 0 0 0 .4-6.98A5.2 5.2 0 0 0 7.2 9.4 2.9 2.9 0 0 0 8 15z";
  const ICONS = {
    sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4",
    moon: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
    cloud: CLOUD,
    partly: `M7 3v1.5 M2.5 8H4 M3.8 4.8l1 1 M9.6 6.2A3 3 0 0 0 4.4 9 ${CLOUD}`,
    fog: `${SMALL_CLOUD} M5 18.5h14 M7 21.5h10`,
    rain: `${SMALL_CLOUD} M9 18l-1 3 M13 18l-1 3 M17 18l-1 3`,
    snow: `${SMALL_CLOUD} M8.5 19h.01 M12.5 19h.01 M16.5 19h.01 M10.5 22h.01 M14.5 22h.01`,
    storm: `${SMALL_CLOUD} M13 16l-3 4h4l-2 3`,
  };

  function weatherIcon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "weather-icon");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }

  function describe(code, isDay = true) {
    const [, label, icon] = WEATHER.find(([limit]) => code <= limit) ?? WEATHER[3];
    return { label, icon: code === 0 && !isDay ? "moon" : icon };
  }

  const LOCATION_MAX_AGE_MS = 30 * 60 * 1000;
  const LOCATION_TIMEOUT_MS = 10000;

  // Where this device is, rounded to about a kilometre: plenty for a forecast,
  // and it keeps nearby devices sharing one cached answer.
  function devicePosition() {
    return new Promise((resolve, reject) => {
      // A page being photographed by the server has no location to give.
      if (snapshotMs || !navigator.geolocation) return reject(new Error("No location service here"));
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => resolve({ latitude: coords.latitude.toFixed(2), longitude: coords.longitude.toFixed(2) }),
        reject,
        { maximumAge: LOCATION_MAX_AGE_MS, timeout: LOCATION_TIMEOUT_MS }
      );
    });
  }

  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat([], { weekday: "long" });
  const round = (value) => `${Math.round(value)}°`;

  function forecastTable(weather) {
    const table = element("table", "detail-table");
    weather.daily.time.forEach((day, index) => {
      const sky = describe(weather.daily.weather_code[index]);
      const row = element("tr");
      row.append(
        element("td", "", index === 0 ? "Today" : dayFormat.format(new Date(`${day}T12:00`))),
        element("td", "", sky.label),
        element("td", "", `${round(weather.daily.temperature_2m_max[index])} / ${round(weather.daily.temperature_2m_min[index])}`),
        element("td", "muted", `Sun ${timeFormat.format(new Date(weather.daily.sunrise[index]))} – ${timeFormat.format(new Date(weather.daily.sunset[index]))}`)
      );
      table.append(row);
    });
    return table;
  }

  registerWidget("weather", {
    accent: "var(--sky)",
    name: "Weather",
    description: "Current conditions, high and low, next sunrise or sunset.",
    size: [5, 2],
    settings: [
      {
        key: "place",
        label: "Location",
        type: "select",
        default: "device",
        options: [["device", "Wherever this device is"], ["fixed", "The place set in the config"]],
        hint: "Falls back to the config if the device will not say",
      },
    ],
    styles: `
      .weather { display: flex; align-items: center; gap: 1.2rem; width: 100%; height: 100%; padding: 0; border: 0; background: none; text-align: left; cursor: pointer; }
      .weather-icon { flex: none; width: min(62cqh, 19cqw); height: min(62cqh, 19cqw); fill: none; stroke: var(--accent); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
      .weather-now { font-size: min(30cqh, 9cqw); font-weight: 500; line-height: 1.15; }
      .weather-more { margin-top: 0.3rem; color: var(--muted); font-size: 0.9rem; line-height: 1.4; }
    `,
    render({ body, settings, refresh, expand, load }) {
      refresh(600, async () => {
        let position = {};
        let where = "For the place set in the config.";
        if (settings.place === "device") {
          try {
            position = await devicePosition();
            where = "For this device's current location.";
          } catch {
            where = "This device did not share its location, so this is for the place set in the config.";
          }
        }
        const weather = await load("weather", position);
        const { current, daily } = weather;
        const sky = describe(current.weather_code, current.is_day);
        const sunrise = new Date(daily.sunrise[0]);
        const sunset = new Date(daily.sunset[0]);
        const now = Date.now();
        const sun =
          now < sunrise ? `Sunrise ${timeFormat.format(sunrise)}`
          : now < sunset ? `Sunset ${timeFormat.format(sunset)}`
          : `Sunrise ${timeFormat.format(new Date(daily.sunrise[1]))}`;
        const button = element("button", "weather");
        button.type = "button";
        const text = element("div");
        text.append(
          element("div", "weather-now", `${round(current.temperature_2m)} ${sky.label}`),
          element("div", "weather-more", `High ${round(daily.temperature_2m_max[0])} · Low ${round(daily.temperature_2m_min[0])} · Feels ${round(current.apparent_temperature)}`),
          element("div", "weather-more", `${sun} · Wind ${Math.round(current.wind_speed_10m)} ${weather.current_units.wind_speed_10m.replace("mp/h", "mph")}`)
        );
        button.append(weatherIcon(sky.icon), text);
        button.addEventListener("click", () =>
          expand("Forecast", (content) => content.append(forecastTable(weather), element("p", "muted", where)))
        );
        body.replaceChildren(button);
      });
    },
  });
}
