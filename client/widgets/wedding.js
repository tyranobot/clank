"use strict";
// Wedding payments, read live from a Google Sheet through the Drive bridge.
// The sheet has a row per item (venue, photographer, florals...) with a few
// payment columns and a cost. A payment cell holds either an amount already
// paid ("2,300") or one still to pay with its date ("5,300.00 DUE PRIOR TO
// 5/6/27"). Every item with a name is shown, even one with nothing filled in
// yet: that is something still to book. A second sheet, the older budget,
// names the vendor for each item where it knows one.
//
// Four widgets read the same two sources: the next payment, where the money
// stands, the schedule of what is due, and every item.
{
  const SHEET_LINK = "https://docs.google.com/spreadsheets/d/";
  const DAY = 86400000;
  // Whole dollars when there are no cents, otherwise always two places.
  const cents = new Intl.NumberFormat([], { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dollars = new Intl.NumberFormat([], { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const money = { format: (value) => (Math.abs(value - Math.round(value)) < 0.005 ? dollars : cents).format(value) };
  const whole = new Intl.NumberFormat([], { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const MONEY_FORMAT = { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 2 };
  const WHOLE_FORMAT = { style: "currency", currency: "USD", maximumFractionDigits: 0 };
  const IGNORED_WORDS = new Set(["and", "or", "the", "of", "a", "bride", "groom"]);

  const SETTINGS = [
    { key: "source", label: "Payments sheet", type: "source", kind: "sheet_rows", default: "wedding_payments" },
    { key: "vendors", label: "Vendors sheet", type: "source", kind: "sheet_rows", default: "wedding_vendors" },
  ];

  const letter = (column) => (column >= 26 ? String.fromCharCode(64 + Math.floor(column / 26)) : "") + String.fromCharCode(65 + (column % 26));
  const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const amountOf = (text) => {
    const found = clean(text).match(/\$?\s*(\d[\d,]*(?:\.\d+)?)/);
    return found ? Number(found[1].replace(/,/g, "")) : null;
  };
  const words = (text) =>
    clean(text).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((word) => word && !IGNORED_WORDS.has(word));

  // "5/5/27" as the end of that day, local time.
  function dateOf(text) {
    const found = clean(text).match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (!found) return null;
    const year = Number(found[3]) < 100 ? 2000 + Number(found[3]) : Number(found[3]);
    return new Date(year, Number(found[1]) - 1, Number(found[2]), 23, 59);
  }

  function today() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function daysUntil(date) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((day - today()) / DAY);
  }

  function whenWords(date) {
    const days = daysUntil(date);
    if (days < 0) return `${-days} day${days === -1 ? "" : "s"} overdue`;
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    if (days < 60) return `In ${days} days`;
    return `In about ${Math.round(days / 30.4)} months`;
  }

  function dateWords(date, long = false) {
    const options = { month: long ? "long" : "short", day: "numeric" };
    if (long || date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
    return date.toLocaleDateString([], options);
  }

  // A payment cell: paid, due on a day, due before a day, or nothing.
  function paymentOf(text, column) {
    const words = clean(text);
    const amount = amountOf(words);
    if (!words || amount === null) return null;
    if (/due/i.test(words)) {
      return { amount, column, due: true, date: dateOf(words), by: /prior|before|by/i.test(words), note: words };
    }
    return amount > 0 ? { amount, column, due: false } : null;
  }

  // Vendor names from the older budget sheet, matched to items by a word they share.
  function vendorsFrom(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const head = rows[0].map((cell) => clean(cell).toLowerCase());
    const itemAt = Math.max(head.indexOf("item"), 0);
    const vendorAt = head.indexOf("vendor");
    if (vendorAt < 0) return [];
    return rows.slice(1)
      .map((row) => ({ words: words(row[itemAt]), vendor: clean(row[vendorAt]) }))
      .filter((entry) => entry.vendor && !/^tbd$/i.test(entry.vendor));
  }

  function vendorFor(name, vendors) {
    const mine = new Set(words(name).flatMap((word) => [word, word.replace(/s$/, "")]));
    return vendors.find((entry) => entry.words.some((word) => mine.has(word) || mine.has(word.replace(/s$/, ""))))?.vendor ?? null;
  }

  // The whole sheet as items, payments due in date order, and totals.
  function ledger(sheet, vendorSheet) {
    const rows = Array.isArray(sheet?.rows) ? sheet.rows : null;
    if (!rows) throw new Error("The payments sheet could not be read");
    const headAt = rows.findIndex((row) => /item/i.test(clean(row[0])));
    if (headAt < 0) throw new Error("The payments sheet has no Item column");
    const head = rows[headAt].map((cell) => clean(cell).toLowerCase());
    const costAt = head.findIndex((cell) => /cost|total/.test(cell));
    const paymentColumns = head.map((cell, at) => (/payment/.test(cell) ? at : -1)).filter((at) => at >= 0);
    const vendors = vendorsFrom(vendorSheet?.rows);
    let sheetTotal = null;
    let totalAt = rows.length;
    const items = [];
    const blankRows = [];
    const first = Number(sheet.first_row) || 1;
    const cellAt = (at, column) => ({ cell: `${letter(column)}${first + at}`, raw: clean(rows[at][column]) });
    for (const [at, row] of rows.entries()) {
      for (const [column, cell] of row.entries()) {
        if (/total/i.test(clean(cell)) && at > headAt) {
          sheetTotal = amountOf(row[column + 1]);
          totalAt = Math.min(totalAt, at);
        }
      }
      if (at <= headAt) continue;
      const name = clean(row[0]);
      if (!row.some((cell) => clean(cell))) blankRows.push(at);
      if (!name || /total/i.test(name)) continue;
      const payments = paymentColumns.map((column) => paymentOf(row[column], rows[headAt][column])).filter(Boolean);
      const paid = payments.filter((payment) => !payment.due).reduce((sum, payment) => sum + payment.amount, 0);
      const scheduled = payments.filter((payment) => payment.due).reduce((sum, payment) => sum + payment.amount, 0);
      const costCell = costAt >= 0 ? amountOf(row[costAt]) : null;
      const cost = costCell ?? (paid + scheduled || null);
      const left = cost === null ? 0 : Math.max(0, Math.round((cost - paid) * 100) / 100);
      const state = cost === null && !payments.length ? "todo" : left < 0.01 ? "paid" : "open";
      const cells = {
        name: cellAt(at, 0),
        cost: costAt >= 0 ? cellAt(at, costAt) : null,
        payments: paymentColumns.map((column) => ({ label: clean(rows[headAt][column]), ...cellAt(at, column) })),
      };
      const item = { name, row: first + at, cells, cost, paid, scheduled, left, unscheduled: Math.max(0, Math.round((left - scheduled) * 100) / 100), payments, state, vendor: vendorFor(name, vendors) };
      for (const payment of payments) payment.item = item;
      items.push(item);
    }
    const due = items.flatMap((item) => item.payments.filter((payment) => payment.due))
      .sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity));
    const cost = items.reduce((sum, item) => sum + (item.cost ?? 0), 0);
    const paid = items.reduce((sum, item) => sum + item.paid, 0);
    return {
      items,
      due,
      cost,
      total: sheetTotal ?? cost,
      paid,
      left: items.reduce((sum, item) => sum + item.left, 0),
      todo: items.filter((item) => item.state === "todo"),
      // Empty rows above the total, where a new item can go.
      freeRows: blankRows.filter((at) => at < totalAt).map((at) => first + at),
      columns: { cost: costAt >= 0 ? letter(costAt) : null },
      link: sheet.id ? SHEET_LINK + sheet.id + "/edit" : null,
      modified: sheet.modified ? new Date(sheet.modified) : null,
    };
  }

  async function read(context) {
    const { load, settings } = context;
    const [sheet, vendors] = await Promise.all([
      load(settings.source || "wedding_payments"),
      load(settings.vendors || "wedding_vendors").catch(() => null),
    ]);
    return ledger(sheet, vendors);
  }

  // Writing back. Each changed cell is sent to the sheet by the source's
  // set_cell action, which runs only from a tap on Save or Mark paid.
  async function writeCells(context, changes) {
    const source = context.settings.source || "wedding_payments";
    for (const { cell, value } of changes) {
      const result = await context.action(source, "set_cell", { cell, value });
      if (result?.reply && result.reply.ok === false) throw new Error(result.reply.error || "The sheet refused the change");
    }
  }

  async function saving(context, button, changes, done) {
    if (!changes.length) {
      context.toast("Nothing was changed");
      done?.();
      return;
    }
    button.disabled = true;
    context.toast("Saving to the sheet");
    try {
      await writeCells(context, changes);
      context.toast(`Saved ${changes.length === 1 ? "the change" : `${changes.length} changes`} to the Payments sheet`);
      done?.();
    } catch (error) {
      context.toast(`Not saved: ${error.message}`);
      button.disabled = false;
    }
  }

  const sheetNumber = (amount) =>
    amount.toLocaleString("en-US", { minimumFractionDigits: Math.abs(amount - Math.round(amount)) < 0.005 ? 0 : 2, maximumFractionDigits: 2 });
  const sheetDate = (iso) => {
    const [year, month, day] = iso.split("-").map(Number);
    return `${month}/${day}/${String(year).slice(-2)}`;
  };
  const isoDate = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

  // A payment cell as the sheet writes it: "2,300" paid, "5,300.00 DUE PRIOR TO 5/6/27" not yet.
  function paymentText(amount, mode, iso) {
    if (amount === null || amount <= 0) return "";
    if (mode === "paid") return sheetNumber(amount);
    const due = amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${due} ${mode === "before" ? "DUE PRIOR TO" : "DUE ON"}${iso ? ` ${sheetDate(iso)}` : ""}`;
  }

  function textField(label, value, placeholder, mode = "text") {
    const wrap = element("label", "wedding-field");
    const input = element("input", "text-input");
    input.type = mode === "date" ? "date" : "text";
    if (mode === "decimal") input.inputMode = "decimal";
    input.value = value ?? "";
    input.placeholder = placeholder;
    input.maxLength = 120;
    wrap.append(element("span", "wedding-field-label", label), input);
    return { wrap, input };
  }

  // The form behind Edit: the item's name, its cost and each payment column.
  function editPage(context, item) {
    context.detail(`Edit ${item.name}`, (content, close) => {
      const page = element("div", "wedding-page");
      const name = textField("Item", item.cells.name.raw, "What it is");
      const cost = item.cells.cost ? textField("Total cost", item.cost === null ? "" : sheetNumber(item.cost), "Not priced yet", "decimal") : null;
      const top = element("div", "wedding-fields");
      top.append(name.wrap);
      if (cost) top.append(cost.wrap);
      page.append(top);
      const rows = item.cells.payments.map((cell) => {
        const was = paymentOf(cell.raw, cell.label);
        let mode = was?.due ? (was.by ? "before" : "on") : "paid";
        const box = element("div", "wedding-payment-edit");
        const amount = textField("Amount", was ? sheetNumber(was.amount) : "", "Nothing", "decimal");
        const date = textField("Date", was?.date ? isoDate(was.date) : "", "", "date");
        const modes = element("div", "wedding-modes");
        const drawModes = () => {
          modes.replaceChildren(choice([["paid", "Paid"], ["on", "Due on"], ["before", "Due by"]], mode, (value) => {
            mode = value;
            drawModes();
          }));
          date.wrap.hidden = mode === "paid";
        };
        drawModes();
        const fields = element("div", "wedding-fields");
        fields.append(amount.wrap, date.wrap);
        box.append(element("div", "wedding-month", cell.label), modes, fields);
        page.append(box);
        return { cell, read: () => paymentText(amountOf(amount.input.value), mode, date.input.value) };
      });
      page.append(element("p", "wedding-hint", "Leave an amount empty to clear that payment. Saving writes straight into the Payments sheet in Drive."));
      const save = actionButton("Save to the sheet", () => {
        const newName = clean(name.input.value);
        if (!newName) {
          context.toast("Give it a name first");
          return;
        }
        const changes = [];
        if (newName !== item.cells.name.raw) changes.push({ cell: item.cells.name.cell, value: newName });
        if (cost) {
          const value = amountOf(cost.input.value);
          const text = value === null ? "" : sheetNumber(value);
          const before = amountOf(item.cells.cost.raw);
          if (text !== (before === null ? "" : sheetNumber(before))) changes.push({ cell: item.cells.cost.cell, value: text });
        }
        for (const row of rows) {
          const text = row.read();
          const before = paymentOf(row.cell.raw, row.cell.label);
          const beforeText = before ? paymentText(before.amount, before.due ? (before.by ? "before" : "on") : "paid", before.date ? isoDate(before.date) : "") : "";
          if (text !== beforeText) changes.push({ cell: row.cell.cell, value: text });
        }
        saving(context, save, changes, close);
      });
      const buttons = element("div", "wedding-buttons");
      buttons.append(save, actionButton("Cancel", () => close()));
      page.append(buttons);
      content.replaceChildren(page);
    });
  }

  // Add a new item in the first empty row above the total.
  function addPage(context) {
    context.detail("Add an item", async (content, close) => {
      const book = await read(context);
      const page = element("div", "wedding-page");
      if (!book.freeRows.length) {
        page.append(message("There is no empty row above the total in the sheet. Add a row there in Google Sheets first."));
        content.replaceChildren(page);
        return;
      }
      const name = textField("Item", "", "Cake, officiant, rehearsal dinner...");
      const cost = book.columns.cost ? textField("Total cost, if known", "", "Not priced yet", "decimal") : null;
      page.append(name.wrap);
      if (cost) page.append(cost.wrap);
      const row = book.freeRows[0];
      const save = actionButton("Add to the sheet", () => {
        const newName = clean(name.input.value);
        if (!newName) {
          context.toast("Give it a name first");
          return;
        }
        const changes = [{ cell: `A${row}`, value: newName }];
        const value = cost ? amountOf(cost.input.value) : null;
        if (value !== null) changes.push({ cell: `${book.columns.cost}${row}`, value: sheetNumber(value) });
        saving(context, save, changes, close);
      });
      const buttons = element("div", "wedding-buttons");
      buttons.append(save, actionButton("Cancel", () => close()));
      page.append(buttons, element("p", "wedding-hint", `It goes in row ${row} of the Payments sheet. Tap it afterwards to add its payments.`));
      content.replaceChildren(page);
    });
  }

  const toWhom = (item) => (item.vendor ? `${item.name}, ${item.vendor}` : item.name);
  const stateWords = (item) =>
    item.state === "todo" ? "Not booked yet" : item.state === "paid" ? "Paid in full" : `${money.format(item.left)} left`;

  function chip(item) {
    return element("span", `wedding-chip ${item.state}`, stateWords(item));
  }

  // The page for one item: what it costs, what is paid, what is due and when.
  function itemPage(context, name) {
    const { detail, ask, open } = context;
    detail(name, async (content) => {
      const book = await read(context);
      const item = book.items.find((entry) => entry.name === name);
      if (!item) {
        content.replaceChildren(message("That item is no longer in the sheet."));
        return;
      }
      const next = item.payments.find((payment) => payment.due);
      const page = element("div", "wedding-page");
      page.append(facts([
        ["Cost", item.cost === null ? "Not priced yet" : money.format(item.cost)],
        ["Paid", item.paid ? money.format(item.paid) : "Nothing yet"],
        ["Left to pay", item.cost === null ? null : money.format(item.left)],
        ["Vendor", item.vendor ?? "Not named in the sheets"],
        ["Next payment", next ? `${money.format(next.amount)}${next.date ? `, ${next.by ? "before" : "on"} ${dateWords(next.date, true)}` : ""}` : null],
      ]));
      if (item.state === "todo") {
        page.append(element("p", "wedding-hint", "Nothing is filled in for this yet. When it is booked, put the cost and payments in its row of the Payments sheet and they will show here."));
      }
      if (item.payments.length) {
        const list = element("div", "wedding-list");
        for (const payment of item.payments) {
          list.append(listRow({
            figure: payment.due ? (payment.date ? dateWords(payment.date) : "Due") : "Paid",
            main: `${payment.column}${payment.due && payment.by ? ", due by then" : ""}`,
            aside: money.format(payment.amount),
          }));
        }
        page.append(list);
      }
      const edits = element("div", "wedding-buttons");
      edits.append(actionButton("Edit", () => editPage(context, item)));
      if (next) {
        const cell = item.cells.payments.find((entry) => entry.label === next.column);
        const paidButton = actionButton(`Mark ${money.format(next.amount)} paid`, () =>
          saving(context, paidButton, [{ cell: cell.cell, value: sheetNumber(next.amount) }]));
        if (cell) edits.append(paidButton);
      }
      page.append(edits);
      if (item.unscheduled > 0.5) page.append(element("p", "wedding-hint", `${money.format(item.unscheduled)} of what is left has no date in the sheet yet.`));
      const buttons = element("div", "wedding-buttons");
      if (next?.date) {
        buttons.append(actionButton("Put it on my calendar", () =>
          ask(`Add my wedding ${item.name} payment of ${money.format(next.amount)}${item.vendor ? ` to ${item.vendor}` : ""} to my calendar as an all-day reminder ${next.by ? "the week before" : "on"} ${dateWords(next.date, true)}.`)));
      }
      if (book.link) buttons.append(actionButton("Open the sheet", () => open(book.link)));
      if (buttons.childElementCount) page.append(buttons);
      content.replaceChildren(page);
    }, { live: true });
  }

  function dueRow(context, payment, maximized) {
    const item = payment.item;
    const overdue = payment.date && daysUntil(payment.date) < 0;
    const main = element("span", "wedding-due-main");
    main.append(
      element("span", "wedding-due-name", toWhom(item)),
      element("span", `wedding-due-when${overdue ? " overdue" : ""}`, payment.date ? `${payment.by ? "Due before then · " : ""}${whenWords(payment.date)}` : "No date"),
    );
    return listRow({
      figure: payment.date ? dateWords(payment.date).replace(/, \d{4}$/, "") : "?",
      main,
      aside: money.format(payment.amount),
      onTap: maximized ? () => itemPage(context, item.name) : undefined,
    });
  }

  const STYLES = `
    .wedding-next { display: flex; flex-direction: column; justify-content: center; gap: 0.25rem; height: 100%; min-height: 0; }
    .wedding-label { color: var(--muted); font-size: max(0.8rem, min(9cqh, 4.5cqw)); }
    .wedding-big { font-size: min(28cqh, 15cqw); font-weight: 300; line-height: 1.05; font-variant-numeric: tabular-nums; }
    .wedding-who { font-size: max(0.95rem, min(11cqh, 6cqw)); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wedding-when { color: var(--accent); font-size: max(0.85rem, min(9cqh, 5cqw)); }
    .wedding-when.overdue, .wedding-due-when.overdue { color: var(--red); }
    .wedding-also { color: var(--muted); font-size: max(0.8rem, min(7.5cqh, 4cqw)); }
    .wedding-bar { display: flex; height: 0.6rem; border-radius: 999px; overflow: hidden; background: var(--line); margin: 0.4rem 0 0.2rem; }
    .wedding-bar span { display: block; height: 100%; }
    .wedding-bar .paid { background: var(--green); }
    .wedding-bar .due { background: var(--peach); }
    .wedding-key { display: flex; flex-wrap: wrap; gap: 0.2rem 0.9rem; font-size: max(0.8rem, min(7.5cqh, 4cqw)); color: var(--muted); }
    .wedding-key b { color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; }
    .wedding-dot { display: inline-block; width: 0.55rem; height: 0.55rem; border-radius: 50%; margin-right: 0.3rem; }
    .wedding-dot.paid { background: var(--green); }
    .wedding-dot.due { background: var(--peach); }
    .wedding-dot.todo { background: var(--overlay); }
    .wedding-list { display: flex; flex-direction: column; }
    .wedding-month { color: var(--muted); font-size: 0.9rem; text-transform: uppercase; letter-spacing: 0.06em; padding: 0.6rem 0 0.2rem; }
    .wedding-due-main { display: flex; flex-direction: column; min-width: 0; }
    .wedding-due-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wedding-due-when { color: var(--muted); font-size: 0.9rem; }
    .wedding-chip { font-size: 0.9rem; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .wedding-chip.paid { color: var(--green); }
    .wedding-chip.open { color: var(--peach); }
    .wedding-chip.todo { color: var(--muted); font-style: italic; }
    .wedding-page { display: flex; flex-direction: column; gap: 0.9rem; max-width: 44rem; }
    .wedding-hint { color: var(--muted); margin: 0; }
    .wedding-buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    .wedding-fields { display: flex; flex-wrap: wrap; gap: 0.8rem; }
    .wedding-fields > * { flex: 1 1 12rem; }
    .wedding-field { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; }
    .wedding-field[hidden] { display: none; }
    .wedding-field-label { color: var(--muted); font-size: 0.9rem; }
    .wedding-field .text-input { box-sizing: border-box; width: 100%; margin: 0; min-height: 2.8rem; }
    .wedding-payment-edit { display: flex; flex-direction: column; gap: 0.5rem; padding-top: 0.3rem; border-top: 1px solid var(--line); }
    .wedding-add { align-self: flex-start; margin-top: 0.8rem; }
    .wedding-study { display: flex; flex-direction: column; gap: 0.8rem; }
    .wedding-study .wedding-next { height: auto; flex: none; }
    .wedding-study .wedding-big { font-size: 4rem; }
    .wedding-study .wedding-who { font-size: 1.5rem; }
    .wedding-study .wedding-when { font-size: 1.15rem; }
    .wedding-study .wedding-label, .wedding-study .wedding-also, .wedding-study .wedding-key { font-size: 1rem; }
    .wedding-study > .button { align-self: flex-start; }
    .wedding-study .kit-chart { height: 16rem; flex: none; }
    .wedding-foot { color: var(--muted); font-size: 0.9rem; padding-top: 0.5rem; }
  `;

  registerWidget("wedding-next", {
    accent: "var(--pink)",
    name: "Next wedding payment",
    description: "The next payment due from the wedding payments sheet: how much, to whom and when.",
    title: "Next payment",
    size: [4, 4],
    settings: SETTINGS,
    styles: STYLES,
    render(context) {
      const { body, refresh, every, number, maximized } = context;
      refresh(300, async () => {
        const book = await read(context);
        const upcoming = book.due.filter((payment) => payment.date);
        if (!upcoming.length) {
          body.replaceChildren(message(book.due.length ? "Payments are due but none has a date in the sheet." : "Nothing is due. Every booked item is paid."));
          return;
        }
        const next = upcoming[0];
        const sameDay = upcoming.filter((payment) => payment !== next && payment.date.toDateString() === next.date.toDateString());
        const wrap = element("div", "wedding-next");
        const big = element("div", "wedding-big");
        big.append(number("next", next.amount, { format: MONEY_FORMAT }));
        const when = element("div", "wedding-when");
        every(60000, () => {
          when.className = `wedding-when${daysUntil(next.date) < 0 ? " overdue" : ""}`;
          when.textContent = `${next.by ? "Before" : "Due"} ${dateWords(next.date, true)} · ${whenWords(next.date)}`;
        });
        wrap.append(big, element("div", "wedding-who", toWhom(next.item)), when);
        if (sameDay.length) {
          wrap.append(element("div", "wedding-also", `Also that day: ${sameDay.map((payment) => `${money.format(payment.amount)} for ${payment.item.name}`).join(", ")}`));
        }
        if (!maximized) {
          const after = upcoming.find((payment) => payment.date > next.date);
          if (after) wrap.append(element("div", "wedding-also", `Then ${money.format(after.amount)} for ${after.item.name}, ${dateWords(after.date)}`));
          body.replaceChildren(wrap);
          return;
        }
        const study = element("div", "wedding-study");
        const list = element("div", "wedding-list");
        list.append(element("div", "wedding-month", "Coming up after that"));
        for (const payment of upcoming.slice(1, 8)) list.append(dueRow(context, payment, true));
        const open = actionButton(`About the ${next.item.name} payment`, () => itemPage(context, next.item.name));
        study.append(wrap, open, list);
        body.replaceChildren(study);
      });
    },
  });

  registerWidget("wedding-money", {
    accent: "var(--pink)",
    name: "Wedding money",
    description: "What the wedding costs in all, what is paid, what is still to pay, and what is not booked yet.",
    title: "Where the money stands",
    size: [4, 4],
    settings: SETTINGS,
    styles: STYLES,
    render(context) {
      const { body, refresh, number, chart, maximized } = context;
      refresh(300, async () => {
        const book = await read(context);
        const wrap = element("div", "wedding-next");
        const big = element("div", "wedding-big");
        big.append(number("left", book.left, { format: WHOLE_FORMAT }));
        const share = book.total ? Math.min(100, (book.paid / book.total) * 100) : 0;
        const bar = element("div", "wedding-bar");
        const paidPart = element("span", "paid");
        paidPart.style.width = `${share}%`;
        const duePart = element("span", "due");
        duePart.style.width = `${100 - share}%`;
        bar.append(paidPart, duePart);
        const key = element("div", "wedding-key");
        const keyPart = (dot, label, value) => {
          const part = element("span");
          part.append(element("span", `wedding-dot ${dot}`), `${label} `, element("b", "", value));
          return part;
        };
        key.append(
          keyPart("paid", "Paid", whole.format(book.paid)),
          keyPart("due", "To pay", whole.format(book.left)),
        );
        if (book.todo.length) key.append(element("span", "", `${book.todo.length} not booked yet`));
        wrap.append(element("div", "wedding-label", "Still to pay"), big, element("div", "wedding-also", `of ${whole.format(book.total)} in all, ${Math.round(share)}% paid`), bar, key);
        if (!maximized) {
          body.replaceChildren(wrap);
          return;
        }
        // What is left to pay, stepping down as each dated payment falls due.
        const now = Date.now() / 1000;
        const x = [now];
        const values = [book.left];
        let left = book.left;
        for (const payment of book.due.filter((entry) => entry.date && entry.date.getTime() / 1000 > now)) {
          const at = payment.date.getTime() / 1000;
          x.push(at - 1);
          values.push(left);
          left = Math.max(0, left - payment.amount);
          x.push(at);
          values.push(left);
        }
        const study = element("div", "wedding-study");
        study.append(wrap);
        if (x.length > 2) {
          const box = element("div", "wedding-chart");
          box.append(chart("left", {
            x,
            axes: true,
            measure: "Still to pay (USD)",
            range: [0, null],
            series: [{ label: "Still to pay", values, colour: "pink", fill: true }],
          }));
          study.append(box);
        }
        const list = element("div", "wedding-list");
        list.append(element("div", "wedding-month", "By cost"));
        for (const item of [...book.items].sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1))) {
          list.append(listRow({
            main: toWhom(item),
            aside: item.cost === null ? chip(item) : money.format(item.cost),
            onTap: () => itemPage(context, item.name),
          }));
        }
        study.append(list);
        body.replaceChildren(study);
      });
    },
  });

  registerWidget("wedding-schedule", {
    accent: "var(--pink)",
    name: "Wedding payment schedule",
    description: "Every wedding payment still to make, in date order, from the payments sheet.",
    title: "Payments due",
    size: [4, 8],
    settings: SETTINGS,
    styles: STYLES,
    render(context) {
      const { body, refresh, maximized } = context;
      refresh(300, async () => {
        const book = await read(context);
        if (!book.due.length) {
          body.replaceChildren(message("Nothing is due. Every booked item is paid."));
          return;
        }
        const list = element("div", "wedding-list");
        let month = null;
        for (const payment of book.due) {
          const label = payment.date ? payment.date.toLocaleDateString([], { month: "long", year: "numeric" }) : "No date yet";
          if (label !== month) {
            const total = book.due.filter((entry) => (entry.date ? entry.date.toLocaleDateString([], { month: "long", year: "numeric" }) : "No date yet") === label)
              .reduce((sum, entry) => sum + entry.amount, 0);
            list.append(element("div", "wedding-month", `${label} · ${money.format(total)}`));
            month = label;
          }
          list.append(dueRow(context, payment, maximized));
        }
        const unscheduled = book.items.filter((item) => item.unscheduled > 0.5);
        for (const item of unscheduled) {
          list.append(listRow({ figure: "?", main: `${toWhom(item)}, no date yet`, aside: money.format(item.unscheduled), onTap: maximized ? () => itemPage(context, item.name) : undefined }));
        }
        const sum = book.due.reduce((total, payment) => total + payment.amount, 0);
        list.append(element("div", "wedding-foot", `${book.due.length} payments, ${money.format(sum)} in all${book.modified ? `. Sheet changed ${dateWords(book.modified)}` : ""}`));
        body.replaceChildren(list);
      });
    },
  });

  registerWidget("wedding-items", {
    accent: "var(--pink)",
    name: "Wedding items",
    description: "Every item on the wedding payments sheet, booked or not, and where each stands.",
    title: "Every item",
    size: [4, 8],
    settings: SETTINGS,
    styles: STYLES,
    render(context) {
      const { body, refresh, maximized } = context;
      let showing = "all";
      const draw = async () => {
        const book = await read(context);
        const groups = [["all", "All"], ["open", "Owed"], ["paid", "Paid"], ["todo", "To book"]];
        const shown = book.items.filter((item) => showing === "all" || item.state === showing);
        const wrap = element("div", "wedding-list");
        if (maximized) wrap.append(choice(groups.map(([value, label]) => [value, `${label} ${value === "all" ? book.items.length : book.items.filter((item) => item.state === value).length}`]), showing, (value) => {
          showing = value;
          draw();
        }));
        for (const item of shown) {
          wrap.append(listRow({
            main: toWhom(item),
            aside: chip(item),
            onTap: maximized ? () => itemPage(context, item.name) : undefined,
          }));
        }
        if (!shown.length) wrap.append(message("Nothing here."));
        if (maximized) {
          const add = actionButton("Add an item", () => addPage(context));
          add.classList.add("wedding-add");
          wrap.append(add);
        }
        if (book.todo.length && showing === "all") wrap.append(element("div", "wedding-foot", `${book.todo.length} still to book: fill in their rows in the sheet as they are.`));
        body.replaceChildren(wrap);
      };
      refresh(300, draw);
    },
  });
}
