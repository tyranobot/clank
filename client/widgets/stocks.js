"use strict";
// Stock price: today's price, change since the last close and a line of the day.
{
  const priceFormat = new Intl.NumberFormat([], { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });

  // A line through today's prices, scaled to fill a 100 x 40 box.
  function sparkline(prices, previousClose) {
    const svgSpace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgSpace, "svg");
    svg.setAttribute("viewBox", "0 0 100 40");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "stock-line");
    const values = prices.filter((value) => value != null);
    if (values.length < 2) return svg;
    const low = Math.min(...values, previousClose);
    const high = Math.max(...values, previousClose);
    const span = high - low || 1;
    const y = (value) => 38 - ((value - low) / span) * 36;
    const base = document.createElementNS(svgSpace, "line");
    for (const [name, value] of [["x1", 0], ["x2", 100], ["y1", y(previousClose)], ["y2", y(previousClose)]]) base.setAttribute(name, value);
    base.setAttribute("class", "stock-base");
    const line = document.createElementNS(svgSpace, "polyline");
    line.setAttribute("points", values.map((value, index) => `${(index / (values.length - 1)) * 100},${y(value)}`).join(" "));
    svg.append(base, line);
    return svg;
  }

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
      .stock { display: flex; flex-direction: column; width: 100%; height: 100%; }
      .stock-name { color: var(--muted); font-size: 0.85rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .stock-price { font-size: min(30cqh, 14cqw); font-weight: 300; line-height: 1.1; }
      .stock-change { font-size: max(0.85rem, min(11cqh, 5cqw)); }
      .stock.up .stock-change { color: var(--green); }
      .stock.down .stock-change { color: var(--red); }
      .stock-line { flex: 1; width: 100%; min-height: 0; margin-top: 4cqh; }
      .stock-line polyline { fill: none; stroke-width: 1.5; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
      .stock.up .stock-line polyline { stroke: var(--green); }
      .stock.down .stock-line polyline { stroke: var(--red); }
      .stock-base { stroke: var(--overlay); stroke-width: 1; stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
    `,
    render({ body, settings, refresh, load, setTitle }) {
      const symbol = settings.symbol.trim().toUpperCase();
      refresh(60, async () => {
        const data = await load(settings.source || "stock_quote", { symbol });
        const result = data.chart?.result?.[0];
        if (!result) throw new Error(data.chart?.error?.description ?? `No quote for ${symbol}`);
        const { meta } = result;
        const price = meta.regularMarketPrice;
        const previousClose = meta.previousClose ?? meta.chartPreviousClose;
        const change = price - previousClose;
        const percent = (change / previousClose) * 100;
        const sign = change >= 0 ? "+" : "−";
        setTitle(meta.symbol);
        const wrap = element("div", `stock ${change >= 0 ? "up" : "down"}`);
        wrap.append(
          element("div", "stock-name", meta.longName ?? meta.shortName ?? meta.symbol),
          element("div", "stock-price", `${priceFormat.format(price)} ${meta.currency ?? ""}`.trim()),
          element("div", "stock-change", `${sign}${priceFormat.format(Math.abs(change))} (${sign}${priceFormat.format(Math.abs(percent))}%) · ${timeFormat.format(new Date(meta.regularMarketTime * 1000))}`),
          sparkline(result.indicators?.quote?.[0]?.close ?? [], previousClose)
        );
        body.replaceChildren(wrap);
      });
    },
  });
}
