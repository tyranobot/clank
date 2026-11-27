"use strict";
// Exchange rate: what one unit of a currency buys in another, its change since
// the day before, and a line of the rate over recent weeks. Built from the kit:
// the rate rolls to its new value and the tile draws a sparkline. Filling the
// screen, it draws a full chart over a choice of stretches with the figures
// behind it, and lists what the same currency buys in every other one; a tap
// on one of those opens that pair, with its own chart.
{
  const rate = { minimumFractionDigits: 4, maximumFractionDigits: 4 };
  const rateFormat = new Intl.NumberFormat([], rate);
  const percentFormat = new Intl.NumberFormat([], { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dateFormat = new Intl.DateTimeFormat([], { month: "short", day: "numeric", timeZone: "UTC" });
  const longDateFormat = new Intl.DateTimeFormat([], { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const currencyNames = new Intl.DisplayNames([], { type: "currency" });
  const amountFormat = new Intl.NumberFormat([], { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const DAY_MS = 86400000;

  // How far back the full-screen chart may go: [range, label, days]. "This
  // year" is what the widget's own source holds; the rest come from the
  // "exchange_history" source, which takes the date to start from.
  const RANGES = [["1m", "Month", 30], ["3m", "3 months", 91], ["ytd", "This year", null], ["1y", "Year", 365], ["5y", "5 years", 1826]];
  // The currencies people ask about most, listed first.
  const MAJOR = ["USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "CNY", "MXN", "INR"];

  function changeText(from, to) {
    const percent = ((to - from) / from) * 100;
    return `${percent >= 0 ? "+" : "−"}${percentFormat.format(Math.abs(percent))}%`;
  }

  // A rate written with as many decimals as its size deserves: 0.8917, 158.18, 18,062.
  function rateText(value) {
    const digits = value >= 1000 ? 0 : value >= 100 ? 2 : value >= 10 ? 3 : 4;
    return new Intl.NumberFormat([], { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  }

  // A currency's name, or its code where the device does not know it.
  function nameOf(code) {
    try {
      return currencyNames.of(code) ?? code;
    } catch {
      return code;
    }
  }

  // The values a source needs to start from a day: its year, month and day.
  function startingFrom(moment) {
    const [fx_year, fx_month, fx_day] = new Date(moment).toISOString().slice(0, 10).split("-");
    return { fx_year, fx_month, fx_day };
  }

  // What a source returned, as [[date, rate], ...] for one currency, oldest first.
  function seriesOf(data, quote) {
    return Object.entries(data.rates ?? {})
      .map(([date, rates]) => [date, rates[quote]])
      .filter(([, value]) => typeof value === "number")
      .sort(([a], [b]) => a.localeCompare(b));
  }

  // One pair over one stretch.
  async function pairOver(load, source, base, quote, range) {
    const [, , days] = RANGES.find(([value]) => value === range);
    let data;
    if (days == null) {
      data = await load(source || "exchange_rates", { fx_base: base, fx_quote: quote });
    } else {
      // Long stretches start on the first of a month, so the same request
      // serves for weeks.
      const start = new Date(Date.now() - days * DAY_MS);
      if (days >= 365) start.setUTCDate(1);
      data = await load("exchange_history", { fx_base: base, fx_quote: quote, ...startingFrom(start) });
    }
    if (!data.rates) throw new Error(data.message ?? `No rates for ${base} to ${quote}`);
    const series = seriesOf(data, quote);
    if (series.length < 2) throw new Error(`No rates for ${base} to ${quote}`);
    return series;
  }

  // The study of one pair: the choice of stretches, the chart and the figures
  // behind it. Used by the widget filling the screen and by a pair's own page.
  function pairStudy({ base, quote, range, series, onPick, chart, chartKey }) {
    const values = series.map(([, value]) => value);
    const latest = values.at(-1);
    const start = values[0];
    const label = RANGES.find(([value]) => value === range)[1].toLowerCase();
    const picker = choice(RANGES.map(([value, name]) => [value, name]), range, onPick);
    picker.classList.add("fx-ranges");
    const graph = chart(chartKey, {
      x: series.map(([date]) => Date.parse(date) / 1000),
      axes: true,
      measure: `${quote} for one ${base}`,
      series: [
        { label: `${base} to ${quote}`, values, colour: latest >= start ? "green" : "red", fill: true },
        { label: "Where it began", values: values.map(() => start), colour: "overlay" },
      ],
    });
    graph.classList.add("fx-chart");
    const low = Math.min(...values);
    const high = Math.max(...values);
    const figures = facts([
      [range === "ytd" ? "This year" : `Over the ${label}`, changeText(start, latest)],
      ["On the day", changeText(values.at(-2), latest)],
      ["Low", `${rateText(low)} · ${dateFormat.format(new Date(series[values.indexOf(low)][0]))}`],
      ["High", `${rateText(high)} · ${dateFormat.format(new Date(series[values.indexOf(high)][0]))}`],
      ["Average", rateText(values.reduce((sum, value) => sum + value, 0) / values.length)],
      [`100 ${base} buys`, `${amountFormat.format(latest * 100)} ${quote}`],
      [`1 ${quote} buys`, `${rateText(1 / latest)} ${base}`],
      ["Rate set", longDateFormat.format(new Date(series.at(-1)[0]))],
    ]);
    return [picker, graph, figures];
  }

  // One other pair in full: what a tap on a currency in the list opens.
  function pairPage(base, quote, { load, chart, toast }) {
    return async (content) => {
      let range = "3m";
      const fill = async () => {
        const series = await pairOver(load, "", base, quote, range);
        const latest = series.at(-1)[1];
        const figure = element("div", "fx-page-rate", rateText(latest));
        figure.append(element("span", "fx-code", quote));
        content.replaceChildren(
          element("div", "fx-page-unit", `1 ${base} in ${nameOf(quote)}`),
          figure,
          ...pairStudy({
            base,
            quote,
            range,
            series,
            chart,
            chartKey: `pair-${quote}`,
            onPick: (picked) => {
              range = picked;
              fill().catch((error) => toast(error.message));
            },
          })
        );
      };
      await fill();
    };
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
      .fx-foot { color: var(--muted); font-size: max(0.8rem, min(7cqh, 4.5cqw)); display: flex; justify-content: space-between; gap: 1em; }
      .fx-full { display: flex; flex-direction: column; gap: 0.9rem; min-height: 100%; }
      .fx-full .fx-unit { font-size: 1rem; }
      .fx-full .fx-rate { font-size: min(9cqh, 9cqw); }
      .fx-full .fx-change { font-size: 1.1rem; }
      .fx-chart { flex: none; height: max(11rem, 26cqh); }
      .fx-page-unit { color: var(--muted); }
      .fx-page-rate { font-size: 2.6rem; font-weight: 300; line-height: 1.1; }
      .fx-heading { margin-top: 0.6rem; color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.08em; }
      .fx-others { columns: 2; column-gap: 2.4rem; }
      .fx-others .list-row { break-inside: avoid; }
      @container (max-width: 44rem) { .fx-others { columns: 1; } }
      .fx-row-rate { color: var(--text); font-variant-numeric: tabular-nums; }
      .fx-row-change { display: inline-block; min-width: 4.6em; text-align: right; font-variant-numeric: tabular-nums; }
    `,
    render({ body, settings, refresh, load, setTitle, maximized, number, chart, detail, toast }) {
      const base = (settings.base || "USD").trim().toUpperCase();
      const quote = (settings.quote || "EUR").trim().toUpperCase();
      const days = Math.max(5, Number(settings.days) || 30);
      setTitle(`${base} to ${quote}`);
      // Which stretch the full-screen chart shows; a tap on a range draws again.
      let range = "3m";
      const draw = async () => {
        const data = await load(settings.source || "exchange_rates", { fx_base: base, fx_quote: quote });
        if (!data.rates) throw new Error(data.message ?? `No rates for ${base} to ${quote}`);
        const series = seriesOf(data, quote);
        if (series.length < 2) throw new Error(`No rates for ${base} to ${quote}`);
        const values = series.map(([, value]) => value);
        const latest = values.at(-1);
        const previous = values.at(-2);
        const figure = element("div", "fx-rate");
        figure.append(number("rate", latest, { format: rate, flash: true }), element("span", "fx-code", quote));
        const unit = element("div", "fx-unit", `1 ${base} · ${dateFormat.format(new Date(series.at(-1)[0]))}`);

        if (!maximized) {
          const shown = series.slice(-days);
          const start = shown[0][1];
          const wrap = element("div", `fx ${latest >= start ? "up" : "down"}`);
          const foot = element("div", "fx-foot");
          foot.append(
            element("span", "", `${shown.length} days`),
            element("span", "", `1 ${quote} = ${rateFormat.format(1 / latest)} ${base}`),
          );
          wrap.append(
            unit,
            figure,
            element("div", "fx-change", `${changeText(previous, latest)} on the day · ${changeText(start, latest)} over ${shown.length} days`),
            sparkline(shown.map(([, value]) => value), { baseline: start }),
            foot,
          );
          return body.replaceChildren(wrap);
        }

        // Filling the screen: the pair over whichever stretch is picked, then
        // what the same currency buys everywhere else, each of which opens.
        const over = await pairOver(load, settings.source, base, quote, range);
        const wrap = element("div", `fx fx-full ${latest >= previous ? "up" : "down"}`);
        wrap.append(
          unit,
          figure,
          element("div", "fx-change", `${changeText(previous, latest)} on the day`),
          ...pairStudy({
            base,
            quote,
            range,
            series: over,
            chart,
            chartKey: "rate",
            onPick: (picked) => {
              range = picked;
              draw().catch((error) => toast(error.message));
            },
          })
        );

        // Every other currency against the same base, over the last fortnight.
        const board = await load("exchange_board", { fx_base: base, ...startingFrom(Date.now() - 14 * DAY_MS) }).catch(() => null);
        const dates = Object.keys(board?.rates ?? {}).sort();
        if (dates.length > 1) {
          const now = board.rates[dates.at(-1)];
          const before = board.rates[dates.at(-2)];
          const codes = Object.keys(now)
            .filter((code) => code !== quote && typeof now[code] === "number")
            .sort((a, b) => (MAJOR.includes(a) ? MAJOR.indexOf(a) : 99) - (MAJOR.includes(b) ? MAJOR.indexOf(b) : 99) || a.localeCompare(b));
          const list = element("div", "fx-others");
          for (const code of codes) {
            const aside = element("span");
            aside.append(element("span", "fx-row-rate", rateText(now[code])));
            if (typeof before[code] === "number") {
              const moved = element("span", "fx-row-change", changeText(before[code], now[code]));
              moved.style.color = now[code] >= before[code] ? "var(--green)" : "var(--red)";
              aside.append(moved);
            }
            list.append(listRow({ figure: code, main: nameOf(code), aside, onTap: () => detail(`${base} to ${code}`, pairPage(base, code, { load, chart, toast })) }));
          }
          wrap.append(element("div", "fx-heading", `What 1 ${base} buys elsewhere`), list);
        }
        body.replaceChildren(wrap);
      };
      refresh(3600, draw);
    },
  });
}
