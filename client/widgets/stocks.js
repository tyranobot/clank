"use strict";
// Stock price: today's price, change since the last close and a line of the day.
// Built from the kit (client/kit.js): the price rolls to its new value and
// tints as it moves, the small tile draws a sparkline, and the widget filling
// the screen draws a full chart with its scales.
{
  const price = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  const priceFormat = new Intl.NumberFormat([], price);
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

  registerWidget("stock", {
    accent: "var(--green)",
    name: "Stock",
    description: "A stock's price today, its change since the last close and a line of the day.",
    size: [4, 3],
    settings: [
      { key: "symbol", label: "Ticker symbol", type: "text", default: "ANT" },
      { key: "source", label: "Quotes from", type: "source", kind: "quote" },
    ],
    styles: `
      .stock { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .stock-name { color: var(--muted); font-size: 0.85rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .stock-price { font-size: min(30cqh, 14cqw); font-weight: 300; line-height: 1.1; }
      .stock-price small { margin-left: 0.3em; color: var(--muted); font-size: 0.35em; font-weight: 400; }
      .stock-change { display: flex; align-items: center; gap: 0.35em; font-size: max(0.85rem, min(11cqh, 5cqw)); }
      .stock-when { color: var(--muted); }
      .stock.up .stock-change { color: var(--green); }
      .stock.down .stock-change { color: var(--red); }
      .stock .sparkline { flex: 1; margin-top: 4cqh; }
      .stock.up .sparkline { color: var(--green); }
      .stock.down .sparkline { color: var(--red); }
      .stock .kit-chart { margin-top: 0.8rem; }
      .maximized .stock-price { font-size: min(16cqh, 11cqw); }
      .maximized .stock-change { font-size: min(5cqh, 3.5cqw); }
    `,
    render({ body, settings, refresh, load, setTitle, maximized, number, chart }) {
      const symbol = settings.symbol.trim().toUpperCase();
      refresh(30, async () => {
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
          element("span", "", `${sign}${priceFormat.format(Math.abs(change))} (${sign}${priceFormat.format(Math.abs(percent))}%)`),
          element("span", "stock-when", timeFormat.format(new Date(meta.regularMarketTime * 1000)))
        );
        wrap.append(element("div", "stock-name", meta.longName ?? meta.shortName ?? meta.symbol), priceLine, changeLine);
        if (maximized && result.timestamp?.length > 1) {
          // Room for the real thing: the day against the clock, with its scales,
          // and yesterday's close as a second line to measure against.
          wrap.append(
            chart("day", {
              x: result.timestamp,
              axes: true,
              series: [
                { label: meta.symbol, values: closes, colour: up ? "green" : "red", fill: true },
                { label: "Previous close", values: result.timestamp.map(() => previousClose), colour: "overlay" },
              ],
            })
          );
        } else {
          wrap.append(sparkline(closes, { baseline: previousClose }));
        }
        body.replaceChildren(wrap);
      });
    },
  });
}
