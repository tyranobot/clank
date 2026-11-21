"use strict";
// Crypto from a source of kind "crypto_trending" (CoinGecko's public MCP
// server): the whole market at a glance, and the coins people are searching
// for most right now.
{
  const SOURCE_SETTING = { key: "source", label: "Data from", type: "source", kind: "crypto_trending" };

  async function market(load, settings) {
    const data = (await load(settings.source || "crypto_trending")).result;
    if (!data?.coins) throw new Error("No market data right now");
    return data;
  }

  const trillions = { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 };
  const percent = (value) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(1)}%`;
  const changeColour = (value) => (value >= 0 ? "var(--green)" : "var(--red)");

  // Prices from a fraction of a cent to tens of thousands of dollars: how a
  // number of that size should be written.
  function priceFormat(value) {
    const digits = value >= 100 ? 0 : value >= 1 ? 2 : Math.min(8, 2 - Math.floor(Math.log10(value)));
    return { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits };
  }

  // "+1.2%" with an arrow, in green or red.
  function changeNote(value, className, after = "") {
    const note = element("span", className);
    note.style.color = changeColour(value);
    note.append(icon(value >= 0 ? "trending-up" : "trending-down"), ` ${percent(value)}${after}`);
    return note;
  }

  registerWidget("crypto-market", {
    name: "Crypto market",
    description: "The total value of all cryptocurrencies, its change today, and Bitcoin's share.",
    accent: "var(--peach)",
    title: "Crypto market",
    size: [4, 8],
    settings: [SOURCE_SETTING],
    styles: `
      .cmarket { display: flex; flex-direction: column; justify-content: center; gap: 1rem; height: 100%; }
      .cmarket-label { color: var(--muted); font-size: max(0.85rem, min(3.5cqh, 6cqw)); text-transform: uppercase; letter-spacing: 0.08em; }
      .cmarket-figure { font-size: min(14cqh, 20cqw); font-weight: 300; line-height: 1; }
      .cmarket-change { font-size: max(1rem, min(6cqh, 9cqw)); font-weight: 500; }
      .cmarket-bar { display: flex; height: 0.7rem; border-radius: 0.35rem; overflow: hidden; background: var(--overlay); }
      .cmarket-bar span { height: 100%; }
      .cmarket-key { display: flex; flex-wrap: wrap; gap: 0.3rem 1.2rem; font-size: max(0.85rem, min(3.5cqh, 6cqw)); color: var(--muted); }
      .cmarket-key b { font-weight: 500; }
    `,
    render({ body, settings, refresh, load, number }) {
      refresh(600, async () => {
        const data = await market(load, settings);
        const wrap = element("div", "cmarket");

        const figure = element("div", "cmarket-figure");
        figure.append(number("value", data.market_cap_usd, { format: trillions, flash: true }));
        wrap.append(element("div", "cmarket-label", "Total value"), figure, changeNote(data.market_cap_change_24h, "cmarket-change", " in a day"));

        // Each coin's share of the whole market.
        const shares = [["Bitcoin", data.btc_dominance, "var(--peach)"], ["Ethereum", data.eth_dominance, "var(--lavender)"], ["Everything else", 100 - data.btc_dominance - data.eth_dominance, "var(--muted)"]];
        const bar = element("div", "cmarket-bar");
        const key = element("div", "cmarket-key");
        for (const [name, share, colour] of shares) {
          const part = element("span");
          part.style.width = `${share}%`;
          part.style.background = colour;
          bar.append(part);
          const item = element("span", "", `${name} `);
          const portion = element("b");
          portion.style.color = colour;
          portion.append(number(`share:${name}`, Math.round(share), { suffix: "%" }));
          item.append(portion);
          key.append(item);
        }
        wrap.append(element("div", "cmarket-label", "Share of the market"), bar, key);
        if (data.active_coins) wrap.append(element("div", "cmarket-key", `${data.active_coins.toLocaleString()} coins tracked`));
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("crypto-trending", {
    name: "Trending coins",
    description: "The coins most searched for on CoinGecko right now, with price and change today.",
    accent: "var(--peach)",
    title: "Trending on CoinGecko",
    size: [8, 8],
    settings: [SOURCE_SETTING, { key: "count", label: "How many to show", type: "number", default: 8, min: 1, max: 15, step: 1 }],
    styles: `
      .ctrend { display: flex; flex-direction: column; height: 100%; }
      .ctrend-row { display: flex; align-items: center; gap: 0.9rem; flex: 1 1 0; min-height: 0; max-height: 4.5rem; border-bottom: 1px solid var(--line); }
      .ctrend-row:last-child { border-bottom: 0; }
      .ctrend-place { flex: none; width: 1.6em; color: var(--accent); font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
      .ctrend-row img { flex: none; height: min(70%, 2.4rem); aspect-ratio: 1; border-radius: 50%; object-fit: cover; }
      .ctrend-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 1.05rem; font-weight: 500; }
      .ctrend-name small { margin-left: 0.5rem; color: var(--muted); font-size: 0.85rem; font-weight: 400; }
      .ctrend-price { flex: none; font-size: 1.05rem; font-variant-numeric: tabular-nums; }
      .ctrend-change { flex: none; width: 5.5em; font-size: 0.95rem; font-weight: 500; text-align: right; font-variant-numeric: tabular-nums; }
    `,
    render({ body, settings, refresh, load, maximized, number }) {
      refresh(600, async () => {
        const data = await market(load, settings);
        const coins = maximized ? data.coins : data.coins.slice(0, settings.count);
        const list = element("div", "ctrend");
        coins.forEach((coin, index) => {
          const row = element("div", "ctrend-row");
          row.append(element("span", "ctrend-place", String(index + 1)));
          if (coin.thumb) {
            const image = element("img");
            image.src = coin.thumb;
            image.alt = "";
            row.append(image);
          }
          const name = element("span", "ctrend-name", coin.name);
          name.append(element("small", "", coin.symbol));
          const cost = element("span", "ctrend-price");
          if (typeof coin.price === "number") cost.append(number(`price:${coin.symbol}`, coin.price, { format: priceFormat(coin.price), flash: true }));
          row.append(name, cost);
          row.append(typeof coin.change === "number" ? changeNote(coin.change, "ctrend-change") : element("span", "ctrend-change"));
          list.append(row);
        });
        body.replaceChildren(list);
      });
    },
  });
}
