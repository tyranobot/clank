"use strict";
// Weather from the "weather" source (Open-Meteo). Tap for the three-day forecast.
{
  // WMO weather codes: [highest code in the group, label, icon by day, icon by
  // night]. The icons are Lucide's, drawn by the kit.
  const WEATHER = [
    [0, "Clear", "sun", "moon"], [1, "Mostly clear", "cloud-sun", "cloud-moon"], [2, "Partly cloudy", "cloud-sun", "cloud-moon"], [3, "Overcast", "cloud", "cloud"],
    [48, "Fog", "cloud-fog", "cloud-fog"], [57, "Drizzle", "cloud-drizzle", "cloud-drizzle"], [67, "Rain", "cloud-rain", "cloud-rain"], [77, "Snow", "cloud-snow", "cloud-snow"],
    [82, "Showers", "cloud-rain", "cloud-rain"], [86, "Snow showers", "cloud-snow", "cloud-snow"], [99, "Thunderstorm", "cloud-lightning", "cloud-lightning"],
  ];

  function describe(code, isDay = true) {
    const [, label, byDay, byNight] = WEATHER.find(([limit]) => code <= limit) ?? WEATHER[3];
    return { label, icon: isDay ? byDay : byNight };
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
      .weather-icon { flex: none; width: min(62cqh, 19cqw); height: min(62cqh, 19cqw); color: var(--accent); }
      .weather-now { font-size: min(30cqh, 9cqw); font-weight: 500; line-height: 1.15; }
      .weather-more { margin-top: 0.3rem; color: var(--muted); font-size: 0.9rem; line-height: 1.4; }
    `,
    render({ body, settings, refresh, expand, load, number }) {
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
        const headline = element("div", "weather-now");
        headline.append(number("now", Math.round(current.temperature_2m), { suffix: "°" }), ` ${sky.label}`);
        text.append(
          headline,
          element("div", "weather-more", `High ${round(daily.temperature_2m_max[0])} · Low ${round(daily.temperature_2m_min[0])} · Feels ${round(current.apparent_temperature)}`),
          element("div", "weather-more", `${sun} · Wind ${Math.round(current.wind_speed_10m)} ${weather.current_units.wind_speed_10m.replace("mp/h", "mph")}`)
        );
        button.append(icon(sky.icon, "weather-icon"), text);
        button.addEventListener("click", () =>
          expand("Forecast", (content) => content.append(forecastTable(weather), element("p", "muted", where)))
        );
        body.replaceChildren(button);
      });
    },
  });
}
