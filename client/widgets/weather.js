"use strict";
// Weather from the "weather" source (Open-Meteo). The tile is now; filling the
// screen adds the next day hour by hour and the week ahead, and a tap on a day
// opens that day: its figures, its temperature as a chart, and every hour.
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

  const hourFormat = new Intl.DateTimeFormat([], { hour: "numeric" });
  const shortDay = new Intl.DateTimeFormat([], { weekday: "short" });
  const HOURS_AHEAD = 24;

  // The hourly forecast as one object per hour.
  function hoursOf(weather) {
    const { time, temperature_2m: heat, weather_code: code, precipitation_probability: rain, wind_speed_10m: wind } = weather.hourly;
    return time.map((moment, index) => ({ at: new Date(moment), day: moment.slice(0, 10), heat: heat[index], code: code[index], rain: rain?.[index], wind: wind?.[index] }));
  }

  // Night by the day's own sunrise and sunset, for the right icon.
  function isDaytime(weather, hour) {
    const index = weather.daily.time.indexOf(hour.day);
    if (index < 0) return true;
    return hour.at >= new Date(weather.daily.sunrise[index]) && hour.at < new Date(weather.daily.sunset[index]);
  }

  function hourCell(weather, hour, label) {
    const cell = element("div", "weather-hour");
    cell.append(
      element("div", "weather-hour-time", label ?? hourFormat.format(hour.at)),
      icon(describe(hour.code, isDaytime(weather, hour)).icon, "weather-hour-icon"),
      element("div", "weather-hour-heat", round(hour.heat)),
      element("div", "weather-hour-rain", hour.rain ? `${hour.rain}%` : "")
    );
    return cell;
  }

  function dayName(day, index) {
    return index === 0 ? "Today" : dayFormat.format(new Date(`${day}T12:00`));
  }

  // One day in full: what a tap on a day in the week ahead opens.
  function dayPage(weather, index, chart) {
    return (content) => {
      const { daily } = weather;
      const hours = hoursOf(weather).filter((hour) => hour.day === daily.time[index]);
      const windUnit = weather.current_units.wind_speed_10m.replace("mp/h", "mph");
      const windiest = Math.max(...hours.map((hour) => hour.wind ?? 0));
      content.append(
        facts([
          ["Sky", describe(daily.weather_code[index]).label],
          ["High", round(daily.temperature_2m_max[index])],
          ["Low", round(daily.temperature_2m_min[index])],
          ["Chance of rain", daily.precipitation_probability_max?.[index] == null ? undefined : `${daily.precipitation_probability_max[index]}%`],
          ["Wind up to", hours.length ? `${Math.round(windiest)} ${windUnit}` : undefined],
          ["Sunrise", timeFormat.format(new Date(daily.sunrise[index]))],
          ["Sunset", timeFormat.format(new Date(daily.sunset[index]))],
        ])
      );
      if (hours.length > 1) {
        const graph = chart(`day-${index}`, {
          x: hours.map((hour) => hour.at / 1000),
          axes: true,
          series: [{ label: "Temperature", unit: "°", values: hours.map((hour) => hour.heat), colour: "sky", fill: true }],
        });
        graph.classList.add("weather-day-chart");
        const strip = element("div", "weather-hours");
        strip.append(...hours.map((hour) => hourCell(weather, hour)));
        content.append(graph, strip);
      }
    };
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
      .weather-full { display: flex; flex-direction: column; gap: 1.2rem; height: 100%; min-height: 0; overflow-y: auto; }
      .weather-full .weather { flex: none; height: auto; cursor: default; }
      .weather-full .weather-icon { width: 6rem; height: 6rem; }
      .weather-full .weather-now { font-size: 2.6rem; }
      .weather-full .weather-more { font-size: 1rem; }
      .weather-hours { display: flex; flex: none; gap: 0.3rem; overflow-x: auto; padding-bottom: 0.4rem; }
      .weather-hour { flex: none; width: 3.6rem; padding: 0.5rem 0; border-radius: 0.8rem; background: var(--bg); text-align: center; }
      .weather-hour-time { color: var(--muted); font-size: 0.75rem; }
      .weather-hour-icon { width: 1.5rem; height: 1.5rem; margin: 0.35rem auto; color: var(--accent); }
      .weather-hour-heat { font-weight: 600; }
      .weather-hour-rain { min-height: 1.1em; color: var(--sky); font-size: 0.72rem; }
      .weather-days { flex: none; }
      .weather-day-sky { display: inline-flex; align-items: center; gap: 0.6rem; }
      .weather-day-sky .icon { color: var(--accent); }
      .weather-day-chart { height: 13rem; }
      .weather-where { flex: none; margin: 0; color: var(--muted); font-size: 0.85rem; }
    `,
    render({ body, settings, refresh, detail, load, number, chart, maximized }) {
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
        const button = element("div", "weather");
        const text = element("div");
        const headline = element("div", "weather-now");
        headline.append(number("now", Math.round(current.temperature_2m), { suffix: "°" }), ` ${sky.label}`);
        text.append(
          headline,
          element("div", "weather-more", `High ${round(daily.temperature_2m_max[0])} · Low ${round(daily.temperature_2m_min[0])} · Feels ${round(current.apparent_temperature)}`),
          element("div", "weather-more", `${sun} · Wind ${Math.round(current.wind_speed_10m)} ${weather.current_units.wind_speed_10m.replace("mp/h", "mph")}`)
        );
        button.append(icon(sky.icon, "weather-icon"), text);
        if (!maximized) return body.replaceChildren(button);

        // Filling the screen: now, the next day hour by hour, and the week,
        // each day of which opens.
        const ahead = hoursOf(weather).filter((hour) => hour.at > now - 3600 * 1000).slice(0, HOURS_AHEAD);
        const strip = element("div", "weather-hours");
        strip.append(...ahead.map((hour, index) => hourCell(weather, hour, index === 0 ? "Now" : undefined)));
        const days = element("div", "weather-days");
        daily.time.forEach((day, index) => {
          const about = describe(daily.weather_code[index]);
          const what = element("span", "weather-day-sky");
          what.append(icon(about.icon), about.label);
          const rain = daily.precipitation_probability_max?.[index];
          days.append(
            listRow({
              figure: index === 0 ? "Today" : shortDay.format(new Date(`${day}T12:00`)),
              main: what,
              aside: `${rain ? `${rain}% rain · ` : ""}${round(daily.temperature_2m_max[index])} / ${round(daily.temperature_2m_min[index])}`,
              onTap: () => detail(dayName(day, index), dayPage(weather, index, chart)),
            })
          );
        });
        const full = element("div", "weather-full");
        full.append(button, strip, days, element("p", "weather-where", where));
        body.replaceChildren(full);
      });
    },
  });
}
