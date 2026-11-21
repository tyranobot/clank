"use strict";
// Exchange rate: what one unit of a currency buys in another, its change since
// the day before, and a line of the rate over recent weeks. Built from the kit:
// the rate rolls to its new value, the tile draws a sparkline and the widget
// filling the screen a full chart against the calendar.
{
  const rate = { minimumFractionDigits: 4, maximumFractionDigits: 4 };
  const rateFormat = new Intl.NumberFormat([], rate);
  const percentFormat = new Intl.NumberFormat([], { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dateFormat = new Intl.DateTimeFormat([], { month: "short", day: "numeric", timeZone: "UTC" });

  function changeText(from, to) {
    const percent = ((to - from) / from) * 100;
    return `${percent >= 0 ? "+" : "−"}${percentFormat.format(Math.abs(percent))}%`;
  }

  registerWidget("currency", {
    accent: "var(--sapphire)",
    name: "Exchange rate",
    description: "What one currency is worth in another, from the European Central Bank's daily rates, with a line of recent weeks.",
    title: "Exchange rate",
    size: [3, 3],
    settings: [
      { key: "base", label: "From currency (code)", type: "text", default: "USD" },
      { key: "quote", label: "To currency (code)", type: "text", default: "EUR" },
      { key: "days", label: "Days in the line", type: "number", default: 30 },
      { key: "source", label: "Rates from", type: "source", kind: "exchange_rates" },
    ],
    styles: `
      .fx { display: flex; flex-direction: column; width: 100%; height: 100%; }
      .fx-unit { color: var(--muted); font-size: max(0.85rem, min(10cqh, 6cqw)); }
      .fx-rate { font-size: min(26cqh, 17cqw); font-weight: 300; line-height: 1.1; white-space: nowrap; }
      .fx-code { font-size: 0.5em; color: var(--muted); margin-left: 0.2em; }
      .fx-change { font-size: max(0.85rem, min(9cqh, 5.5cqw)); }
      .fx.up .fx-change { color: var(--green); }
      .fx.down .fx-change { color: var(--red); }
      .fx .sparkline { flex: 1; margin-top: 3cqh; }
      .fx.up .sparkline { color: var(--green); }
      .fx.down .sparkline { color: var(--red); }
      .fx .kit-chart { margin: 0.8rem 0 0.4rem; }
      .maximized .fx-rate { font-size: min(16cqh, 11cqw); }
      .maximized .fx-change { font-size: min(4.5cqh, 3cqw); }
      .fx-foot { color: var(--muted); font-size: max(0.8rem, min(7cqh, 4.5cqw)); display: flex; justify-content: space-between; gap: 1em; }
      .fx-stats { display: flex; gap: 2em; margin-top: 1em; font-size: max(0.9rem, min(4cqh, 2.5cqw)); }
      .fx-stats span { color: var(--muted); margin-right: 0.4em; }
    `,
    render({ body, settings, refresh, load, setTitle, maximized, number, chart }) {
      const base = (settings.base || "USD").trim().toUpperCase();
      const quote = (settings.quote || "EUR").trim().toUpperCase();
      const days = Math.max(5, Number(settings.days) || 30);
      setTitle(`${base} to ${quote}`);
      refresh(3600, async () => {
        const data = await load(settings.source || "exchange_rates", { fx_base: base, fx_quote: quote });
        if (!data.rates) throw new Error(data.message ?? `No rates for ${base} to ${quote}`);
        const series = Object.entries(data.rates)
          .map(([date, rates]) => [date, rates[quote]])
          .filter(([, value]) => typeof value === "number")
          .sort(([a], [b]) => a.localeCompare(b));
        if (series.length < 2) throw new Error(`No rates for ${base} to ${quote}`);
        const values = series.map(([, value]) => value);
        const latest = values.at(-1);
        const previous = values.at(-2);
        const shown = series.slice(-(maximized ? Math.max(days, 90) : days));
        const start = shown[0][1];
        const wrap = element("div", `fx ${latest >= start ? "up" : "down"}`);
        const figure = element("div", "fx-rate");
        figure.append(number("rate", latest, { format: rate, flash: true }), element("span", "fx-code", quote));
        const foot = element("div", "fx-foot");
        foot.append(
          element("span", "", `${shown.length} days`),
          element("span", "", `1 ${quote} = ${rateFormat.format(1 / latest)} ${base}`),
        );
        wrap.append(
          element("div", "fx-unit", `1 ${base} · ${dateFormat.format(new Date(series.at(-1)[0]))}`),
          figure,
          element("div", "fx-change", `${changeText(previous, latest)} on the day · ${changeText(start, latest)} over ${shown.length} days`),
        );
        if (maximized) {
          const stats = element("div", "fx-stats");
          const window = shown.map(([, value]) => value);
          for (const [label, text] of [
            ["Low", rateFormat.format(Math.min(...window))],
            ["High", rateFormat.format(Math.max(...window))],
            ["Since January 1", changeText(values[0], latest)],
          ]) {
            const item = element("div", "", text);
            item.prepend(element("span", "", label));
            stats.append(item);
          }
          wrap.append(stats);
        }
        if (maximized) {
          wrap.append(
            chart("rate", {
              x: shown.map(([date]) => Date.parse(date) / 1000),
              axes: true,
              series: [{ label: `${base} to ${quote}`, values: shown.map(([, value]) => value), colour: latest >= start ? "green" : "red", fill: true }],
            })
          );
        } else {
          wrap.append(sparkline(shown.map(([, value]) => value), { baseline: start }));
        }
        wrap.append(foot);
        body.replaceChildren(wrap);
      });
    },
  });
}
