"use strict";
// Stock price: today's price, change since the last close and a line of the day.
// Built from the kit (client/kit.js): the price rolls to its new value and
// tints as it moves, the small tile draws a sparkline, and the widget filling
// the screen draws a full chart with its scales, a choice of how far back it
// goes, and the figures behind the price.
{
  // How far back the chart may go: [range, label, gap between points].
  const RANGES = [["1d", "Day", "5m"], ["5d", "Week", "30m"], ["1mo", "Month", "1d"], ["1y", "Year", "1d"], ["5y", "5 years", "1wk"]];
  const compact = new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 });
  const price = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  const priceFormat = new Intl.NumberFormat([], price);
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

  registerWidget("stock", {
    accent: "var(--green)",
    name: "Stock",
    description: "A stock's price today, its change since the last close and a line of the day.",
    size: [4, 3],
    settings: [
      { key: "symbol", personal: true, label: "Ticker symbol", type: "text", default: "ANT" },
      { key: "source", label: "Quotes from", type: "source", kind: "quote" },
    ],
    styles: `
      .stock { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .stock-name { color: var(--muted); font-size: 0.85rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .stock-price { font-size: min(30cqh, 14cqw); font-weight: 300; line-height: 1.1; }
      .stock-price small { margin-left: 0.3em; color: var(--muted); font-size: 0.35em; font-weight: 400; }
      .stock-change { display: flex; align-items: center; gap: 0.35em; font-size: max(0.85rem, min(11cqh, 5cqw)); }
      .stock-change { flex-wrap: wrap; column-gap: 0.35em; row-gap: 0; }
      .stock-change span { white-space: nowrap; }
      .stock-when { color: var(--muted); }
      @container (max-width: 16rem) { .stock-when { display: none; } }
      /* A short tile gives the name's line to the price and the sparkline. */
      @container (max-height: 10rem) { .stock-name { display: none; } }
      .stock.up .stock-change { color: var(--green); }
      .stock.down .stock-change { color: var(--red); }
      .stock .sparkline { flex: 1; margin-top: 4cqh; }
      .stock.up .sparkline { color: var(--green); }
      .stock.down .sparkline { color: var(--red); }
      .stock .kit-chart { flex: 1; min-height: 8rem; margin-top: 0.8rem; }
      .stock-ranges { margin-top: 0.9rem; }
      .stock .facts { margin-top: 1rem; }
      .maximized .stock-price { font-size: min(16cqh, 11cqw); }
      .maximized .stock-change { font-size: min(5cqh, 3.5cqw); }
    `,
    render({ body, settings, refresh, load, setTitle, maximized, number, chart, toast }) {
      const symbol = settings.symbol.trim().toUpperCase();
      // Which stretch the full-screen chart shows; a tap on a range draws again.
      let range = "1d";
      const draw = async () => {
        const data = await load(settings.source || "stock_quote", { symbol });
        const result = data.chart?.result?.[0];
        if (!result) throw new Error(data.chart?.error?.description ?? `No quote for ${symbol}`);
        const { meta } = result;
        const now = meta.regularMarketPrice;
        const previousClose = meta.previousClose ?? meta.chartPreviousClose;
        const change = now - previousClose;
        const percent = (change / previousClose) * 100;
        const up = change >= 0;
        const sign = up ? "+" : "−";
        const closes = result.indicators?.quote?.[0]?.close ?? [];
        setTitle(meta.symbol);

        const wrap = element("div", `stock ${up ? "up" : "down"}`);
        const priceLine = element("div", "stock-price");
        priceLine.append(number("price", now, { format: price, flash: true }));
        if (meta.currency) priceLine.append(element("small", "", meta.currency));
        const changeLine = element("div", "stock-change");
        changeLine.append(
          icon(up ? "trending-up" : "trending-down"),
          element("span", "", `${sign}${priceFormat.format(Math.abs(change))}`),
          element("span", "", `(${sign}${priceFormat.format(Math.abs(percent))}%)`),
          element("span", "stock-when", timeFormat.format(new Date(meta.regularMarketTime * 1000)))
        );
        wrap.append(element("div", "stock-name", meta.longName ?? meta.shortName ?? meta.symbol), priceLine, changeLine);
        if (maximized) {
          // Room for the real thing: the price against the clock, with its
          // scales, over whichever stretch is picked. The day is measured
          // against yesterday's close; longer stretches against where they began.
          const [, , interval] = RANGES.find(([value]) => value === range);
          const past = range === "1d" ? result : (await load("stock_history", { symbol, range, interval })).chart?.result?.[0];
          const times = past?.timestamp ?? [];
          const values = past?.indicators?.quote?.[0]?.close ?? [];
          const start = range === "1d" ? previousClose : values.find((value) => value != null);
          const rose = now >= start;
          const picker = choice(RANGES.map(([value, label]) => [value, label]), range, (picked) => {
            range = picked;
            draw().catch((error) => toast(error.message));
          });
          picker.classList.add("stock-ranges");
          wrap.append(picker);
          if (times.length > 1) {
            wrap.append(
              chart("price", {
                x: times,
                axes: true,
                measure: meta.currency ? `Price (${meta.currency})` : "Price",
                series: [
                  { label: meta.symbol, values, colour: rose ? "green" : "red", fill: true },
                  { label: range === "1d" ? "Previous close" : "Where it began", values: times.map(() => start), colour: "overlay" },
                ],
              })
            );
          }
          const money = (value) => (value == null ? undefined : priceFormat.format(value));
          const over = start ? ((now - start) / start) * 100 : null;
          wrap.append(
            facts([
              [range === "1d" ? "Since the close" : `Over the ${RANGES.find(([value]) => value === range)[1].toLowerCase()}`, over == null ? undefined : `${over >= 0 ? "+" : "−"}${priceFormat.format(Math.abs(over))}%`],
              ["Day's low", money(meta.regularMarketDayLow)],
              ["Day's high", money(meta.regularMarketDayHigh)],
              ["Previous close", money(previousClose)],
              ["52-week low", money(meta.fiftyTwoWeekLow)],
              ["52-week high", money(meta.fiftyTwoWeekHigh)],
              ["Volume", meta.regularMarketVolume ? compact.format(meta.regularMarketVolume) : undefined],
              ["Exchange", meta.fullExchangeName],
            ])
          );
        } else {
          wrap.append(sparkline(closes, { baseline: previousClose }));
        }
        body.replaceChildren(wrap);
      };
      refresh(30, draw);
    },
  });
}
