"use strict";
// Parcels: what is on its way, to the person or to someone they are sending
// to, as the `parcels` source works it out from order and shipping emails
// (desk_display/providers/parcels.py). A tile for each thing a glance is for
// (how many are coming, what comes today, what has not shipped, what will
// miss a day that matters), lists by who they are going to, and the days
// ahead as a chart. Filling the screen with any of them shows every parcel
// by the day it is due; each opens a page with its steps and where to follow
// it. Most shops never write to say a parcel came, so the source takes one to
// have come when little doubt is left: it is shown as likely arrived, with
// why, and its page lets the person say it has not, or of any other that it
// has.
{
  const DAY = 86400;
  const dayFormat = new Intl.DateTimeFormat([], { weekday: "short", month: "short", day: "numeric" });
  const shortFormat = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });
  const momentFormat = new Intl.DateTimeFormat([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  // What each stage is called, and its icon.
  const STAGES = {
    ordered: ["Not shipped yet", "clock"],
    shipped: ["On its way", "truck"],
    out: ["Out for delivery", "package-open"],
    delivered: ["Delivered", "package-check"],
  };
  // What each step was, looking back on it.
  const STEPS = { ordered: "Ordered", shipped: "Shipped", out: "Out for delivery", delivered: "Delivered" };
  // Why a parcel nobody called delivered is taken to have come.
  const REASONS = {
    out: "It was out for delivery, and a day and more has passed.",
    due: "The day it was due has come and gone.",
    transit: "It shipped a week and more ago, with no day given.",
  };
  const FILTERS = [["coming", "On the way"], ["mine", "To you"], ["others", "To others"], ["delivered", "Delivered"], ["quiet", "No news"]];

  // A calendar date ("2026-12-16") as that day on this display's clock.
  function dayOf(date) {
    const [year, month, day] = date.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function today() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function dateOf(day) {
    const two = (value) => String(value).padStart(2, "0");
    return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
  }

  const daysAway = (date) => Math.round((dayOf(date) - today()) / (DAY * 1000));

  function dayWord(date) {
    const away = daysAway(date);
    if (away === 0) return "Today";
    if (away === 1) return "Tomorrow";
    if (away === -1) return "Yesterday";
    return dayFormat.format(dayOf(date));
  }

  // The same in the middle of a sentence: "came yesterday", "came Thu, Dec 10".
  const dayWithin = (date) => (Math.abs(daysAway(date)) <= 1 ? dayWord(date).toLowerCase() : dayWord(date));

  const came = (parcel) => parcel.status === "delivered";
  const overdue = (parcel) => !came(parcel) && Boolean(parcel.arriving) && daysAway(parcel.arriving) < 0;
  // Due after the day it is wanted by: only what an email gave a date for.
  const misses = (parcel, needed) => Boolean(needed) && !came(parcel) && Boolean(parcel.arriving) && parcel.arriving > needed;

  // When a parcel is due, in a few words.
  function due(parcel) {
    if (came(parcel)) return dayWord(parcel.delivered.slice(0, 10));
    if (!parcel.arriving) return "No date yet";
    if (overdue(parcel)) return `Was due ${daysAway(parcel.arriving) === -1 ? "yesterday" : shortFormat.format(dayOf(parcel.arriving))}`;
    if (parcel.arriving_from) return `${shortFormat.format(dayOf(parcel.arriving_from))} to ${shortFormat.format(dayOf(parcel.arriving))}`;
    return dayWord(parcel.arriving);
  }

  // Who it is going to: a name where an email gave one, else the town.
  function goingTo(parcel) {
    if (parcel.to) return parcel.to;
    if (parcel.mine === false) return parcel.place;
    return "";
  }

  function chosen(parcels, filter) {
    const coming = parcels.filter((parcel) => !came(parcel) && !parcel.stale);
    if (filter === "mine") return coming.filter((parcel) => parcel.mine !== false);
    if (filter === "others") return coming.filter((parcel) => parcel.mine === false);
    if (filter === "delivered") return parcels.filter(came);
    if (filter === "quiet") return parcels.filter((parcel) => parcel.stale);
    return coming;
  }

  function stateOf(parcel, needed) {
    if (parcel.assumed) return "likely";
    if (came(parcel)) return "came";
    if (misses(parcel, needed) || overdue(parcel) || parcel.late) return "warn";
    return parcel.status;
  }

  // One parcel as a row: its stage, the shop and what is in it, when it is
  // due and who it is for.
  function row(parcel, { onTap, needed, contents, occasion }) {
    // A parcel only taken to have come has a plainer mark than one an email
    // or the person called delivered.
    const picture = parcel.assumed ? "package" : (STAGES[parcel.status] ?? STAGES.shipped)[1];
    const main = element("span", "parcels-main");
    main.append(element("span", "parcels-shop", parcel.shop));
    const things = contents && parcel.items.length ? parcel.items.join(", ") : "";
    const inside = parcel.assumed ? ["Likely arrived", things].filter(Boolean).join(" · ") : things || STAGES[parcel.status]?.[0];
    main.append(element("span", "parcels-items", parcel.late && !came(parcel) ? `Delayed · ${inside}` : inside));
    const aside = element("span", "parcels-aside");
    aside.append(element("span", "parcels-when", due(parcel)));
    const under = misses(parcel, needed) ? `after ${occasion || shortFormat.format(dayOf(needed))}` : goingTo(parcel) && `to ${goingTo(parcel)}`;
    if (under) aside.append(element("span", "parcels-to", under));
    const figure = icon(picture);
    const made = listRow({ figure, main, aside, onTap, clamp: false });
    made.classList.add("parcels-row", `parcels-${stateOf(parcel, needed)}`);
    return made;
  }

  // The page for one parcel.
  function page(context, source, parcel, redraw) {
    const { detail, action, open, toast, settings } = context;
    detail(parcel.shop, (content, close) => {
      const wrap = element("div", "parcels-page");
      const stage = parcel.assumed ? "Likely arrived" : parcel.marked ? "You said it came" : STAGES[parcel.status][0];
      const pieces = parcel.arrived_pieces && !came(parcel) ? `${parcel.arrived_pieces} of ${parcel.pieces} have come` : parcel.pieces > 1 ? String(parcel.pieces) : "";
      const where = parcel.mine === true && !parcel.to ? "You" : [parcel.to, parcel.place].filter(Boolean).join(", ");
      wrap.append(facts([
        ["Stage", parcel.late && !came(parcel) ? `${stage}, delayed` : stage],
        [parcel.assumed ? "Likely came" : came(parcel) ? "Came" : "Due", due(parcel).replace(/^Was due /, "").replace(/^./, (letter) => letter.toUpperCase())],
        ["Going to", where],
        ["Carrier", parcel.carrier],
        ["Tracking number", parcel.tracking],
        ["Order", parcel.order],
        ["Pieces", pieces],
        ["Sent from", parcel.sent_from],
      ]));
      // An order whose own page is read has two things that could have
      // said it came.
      const silent = parcel.checked ? "neither an email nor the shop's order page has said it came" : "no email has said it came";
      if (misses(parcel, settings.needed_by)) wrap.append(element("div", "parcels-note warn", `Due after ${settings.occasion || shortFormat.format(dayOf(settings.needed_by))}.`));
      else if (overdue(parcel)) wrap.append(element("div", "parcels-note warn", `The day it was due has passed and ${silent}.`));
      if (parcel.assumed) wrap.append(element("div", "parcels-note", `${silent.replace(/^./, (letter) => letter.toUpperCase()).replace("has said", "said")}. ${REASONS[parcel.why] ?? ""}`));
      if (parcel.held) wrap.append(element("div", "parcels-note", "You said it has not come, so it stays with what is on its way until an email or you say it has."));
      if (settings.contents !== false && parcel.items.length) {
        wrap.append(element("div", "parcels-head", "What is in it"));
        for (const item of parcel.items) wrap.append(listRow({ main: item, clamp: false }));
      }
      wrap.append(element("div", "parcels-head", parcel.checked ? "What the emails and the order page said" : "What the emails said"));
      for (const step of parcel.steps) {
        const picture = STAGES[step.status]?.[1] ?? "mail";
        wrap.append(listRow({ figure: icon(picture), main: STEPS[step.status] ?? step.status, aside: momentFormat.format(new Date(step.at)) }));
      }
      wrap.append(element("div", "parcels-note", `From ${parcel.emails} ${parcel.emails === 1 ? "email" : "emails"}, the latest ${timeAgo(new Date(parcel.updated).getTime())}.`));
      // The shop's own page for the order, which the server reads for news
      // later than the emails. Its words are the shop's: shown, not trusted.
      if (parcel.checked) {
        const read = timeAgo(new Date(parcel.checked).getTime());
        wrap.append(element("div", "parcels-note", parcel.page_says ? `The shop's page for this order, read ${read}, says: ${parcel.page_says}.` : `The shop's page for this order was read ${read}.`));
      }
      const buttons = element("div", "button-row");
      if (parcel.track) {
        buttons.append(actionButton(parcel.carrier && parcel.tracking ? `Follow it at ${parcel.carrier}` : "See the order", () => open(parcel.track), "button primary"));
      }
      const mark = async (what, done) => {
        try {
          await action(source, "arrived", { id: parcel.id, ...what });
          toast(done);
        } catch (error) {
          toast(error.message);
        }
        close();
        redraw();
      };
      if (parcel.marked) buttons.append(actionButton("It has not come after all", () => mark({ undo: true }, "Put back with what is on its way")));
      else if (parcel.assumed) buttons.append(actionButton("It has not come", () => mark({ came: false }, "Put back with what is on its way")));
      else if (!came(parcel)) buttons.append(actionButton("Mark as arrived", () => mark({}, "Marked as arrived")));
      wrap.append(buttons);
      content.append(wrap);
    });
  }

  // Every parcel of one kind, under the day each is due, for a widget
  // filling the screen. `view` holds which kind is showing.
  function everything(context, source, data, view, redraw, above) {
    const { settings } = context;
    const wrap = element("div", "parcels-full");
    if (data.reading || data.searching) wrap.append(element("div", "parcels-note", "Still reading the mail: more may turn up in a few minutes."));
    const offered = FILTERS.filter(([value]) => (data.home || !["mine", "others"].includes(value)) && (value !== "quiet" || data.parcels.some((parcel) => parcel.stale)));
    if (!offered.some(([value]) => value === view.filter)) view.filter = "coming";
    wrap.append(choice(offered, view.filter, (value) => {
      view.filter = value;
      redraw();
    }));
    if (above) wrap.append(above);
    const list = element("div", "parcels-list");
    const shown = chosen(data.parcels, view.filter);
    let heading = null;
    for (const parcel of shown) {
      const group = came(parcel) || view.filter === "quiet" ? "" : !parcel.arriving ? "No date yet" : overdue(parcel) ? "Overdue" : dayWord(parcel.arriving);
      if (group && group !== heading) list.append(element("div", "parcels-head", group));
      heading = group;
      list.append(row(parcel, { onTap: () => page(context, source, parcel, redraw), needed: settings.needed_by, contents: settings.contents !== false, occasion: settings.occasion }));
    }
    if (!shown.length) list.append(message(view.filter === "delivered" ? "Nothing has come in the past few days" : "Nothing on its way"));
    wrap.append(list);
    if (data.following) wrap.append(element("div", "parcels-note", `${data.following === 1 ? "One order's own page is" : `${data.following} orders' own pages are`} read every half hour for news later than the emails.`));
    return wrap;
  }

  const SHARED = [
    { key: "source", label: "Parcels from", type: "source", kind: "parcels" },
    { key: "needed_by", label: "Wanted by (a date such as 2026-12-24)", type: "text", default: "" },
    { key: "occasion", label: "What that day is", type: "text", default: "" },
    { key: "contents", label: "Show what is in each parcel", type: "toggle", default: true },
  ];

  // The day things are wanted by, if it is a date and has not passed.
  function wantedBy(settings) {
    const date = String(settings.needed_by || "");
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && daysAway(date) >= 0 ? date : "";
  }

  registerWidget("parcels-tile", {
    name: "Parcels: one number",
    description: "How many parcels are on the way, come today, have not shipped, are going to other people, or will miss a day you name.",
    accent: "var(--peach)",
    title: "On the way",
    size: [3, 2],
    settings: [
      SHARED[0],
      { key: "what", label: "Count", type: "select", default: "coming", options: [["coming", "On the way"], ["today", "Arriving today"], ["not_shipped", "Not shipped yet"], ["others", "Going to other people"], ["needed", "Due after the day they are wanted"]] },
      ...SHARED.slice(1),
    ],
    styles: `
      .parcels-tile { display: flex; flex-direction: column; justify-content: center; gap: 0.1em; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .parcels-tile > * { flex: none; min-width: 0; }
      .parcels-figure { font-size: min(30cqh, 19cqw); font-weight: 300; line-height: 1; white-space: nowrap; }
      .parcels-tile.warn .parcels-figure { color: var(--peach); }
      .parcels-tile.good .parcels-figure { color: var(--green); }
      .parcels-what, .parcels-under { color: var(--muted); font-size: max(0.95rem, min(10cqh, 4.2cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .parcels-what { color: var(--text); }
      @container (max-height: 4.5rem) { .parcels-under { display: none; } }
      .parcels-full { display: flex; flex-direction: column; gap: 0.6rem; width: 100%; height: 100%; min-height: 0; }
      .parcels-full > * { flex: none; }
      .parcels-full > .parcels-list { flex: 1 1 0; min-height: 0; overflow-y: auto; }
      .parcels-list { width: 100%; }
      .parcels-row { align-items: center; gap: 0.7rem; }
      .parcels-row .figure { flex: none; display: flex; color: var(--muted); font-size: 1.15rem; }
      .parcels-row.parcels-shipped .figure { color: var(--blue); }
      .parcels-row.parcels-out .figure, .parcels-row.parcels-came .figure { color: var(--green); }
      .parcels-row.parcels-likely .figure { color: var(--teal); }
      .parcels-row.parcels-warn .figure, .parcels-row.parcels-warn .parcels-when { color: var(--peach); }
      .parcels-row > .aside { flex: none; max-width: 48%; min-width: 0; font-size: 0.95rem; }
      .parcels-main, .parcels-aside { display: flex; flex-direction: column; width: 100%; min-width: 0; }
      .parcels-aside { align-items: flex-end; text-align: right; }
      .parcels-aside > * { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
      .parcels-shop { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .parcels-items, .parcels-to { color: var(--muted); font-size: 0.95rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .parcels-when { white-space: nowrap; }
      .maximized .parcels-items { white-space: normal; }
      .parcels-head { margin-top: 0.7rem; color: var(--muted); font-size: 0.95rem; font-weight: 600; }
      .parcels-note { color: var(--muted); font-size: 0.95rem; }
      .parcels-note.warn { color: var(--peach); }
      .parcels-page { display: flex; flex-direction: column; gap: 0.5rem; max-width: 46rem; }
      .parcels-page .button-row { margin-top: 0.8rem; }
      .parcels-page .fact-value { overflow-wrap: anywhere; }
      .parcels-page .list-row .figure { color: var(--muted); }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized, number, setTitle } = context;
      const source = settings.source || "parcels";
      const view = { filter: { others: "others", needed: "coming" }[settings.what] ?? "coming" };
      const draw = async () => {
        const data = await load(source);
        if (maximized) return body.replaceChildren(everything(context, source, data, view, draw));
        const needed = wantedBy(settings);
        const coming = chosen(data.parcels, "coming");
        const names = (parcels, of) => [...new Set(parcels.map(of).filter(Boolean))].join(", ");
        let shown = coming;
        let what = "on the way";
        let under = "";
        let state = "";
        if (settings.what === "today") {
          shown = coming.filter((parcel) => parcel.arriving === dateOf(today()));
          what = "due today";
          under = names(shown, (parcel) => parcel.shop);
        } else if (settings.what === "not_shipped") {
          shown = coming.filter((parcel) => parcel.status === "ordered");
          what = "not shipped yet";
          under = names(shown, (parcel) => parcel.shop);
        } else if (settings.what === "others") {
          shown = chosen(data.parcels, "others");
          what = "going to other people";
          under = data.home ? names(shown, goingTo) : "Set parcels_home to tell them apart";
        } else if (settings.what === "needed") {
          const label = settings.occasion || (needed ? shortFormat.format(dayOf(needed)) : "the day");
          shown = coming.filter((parcel) => misses(parcel, needed));
          what = `due after ${label}`;
          state = shown.length ? "warn" : "good";
          const undated = coming.filter((parcel) => !parcel.arriving).length;
          under = undated ? `${undated} more with no date` : "";
          // The heading counts the days down, unless the person gave it one.
          const left = needed ? daysAway(needed) : null;
          if (left !== null) setTitle(left ? `${left} ${left === 1 ? "day" : "days"} left` : "Last day");
        } else {
          const next = coming.find((parcel) => parcel.arriving && !overdue(parcel));
          under = next ? `Next: ${next.arriving_from ? due(next) : dayWithin(next.arriving)}` : "";
        }
        const wrap = element("div", `parcels-tile ${state}`);
        const figure = element("div", "parcels-figure");
        figure.append(number("count", shown.length));
        wrap.append(figure, element("div", "parcels-what", what));
        if (under) wrap.append(element("div", "parcels-under", under));
        body.replaceChildren(wrap);
      };
      refresh(300, draw);
    },
  });

  registerWidget("parcels-list", {
    name: "Parcels: a list",
    description: "The parcels on their way to you, to other people, or lately delivered: the shop, what is in it, when it is due and who it is for. Filling the screen, tap one for its steps and where to follow it.",
    accent: "var(--peach)",
    title: "On the way",
    size: [4, 5],
    settings: [
      SHARED[0],
      { key: "whose", label: "Show", type: "select", default: "coming", options: [["coming", "Everything on the way"], ["mine", "Coming to you"], ["others", "Going to other people"], ["delivered", "Lately delivered"]] },
      ...SHARED.slice(1),
    ],
    render(context) {
      const { body, settings, refresh, load, maximized, notice } = context;
      const source = settings.source || "parcels";
      const view = { filter: settings.whose || "coming" };
      // How many had come when last drawn: one more is worth a glance.
      let delivered = null;
      const draw = async () => {
        const data = await load(source);
        const arrived = data.parcels.filter(came).length;
        if (delivered !== null && arrived > delivered) notice();
        delivered = arrived;
        if (maximized) return body.replaceChildren(everything(context, source, data, view, draw));
        const needed = wantedBy(settings);
        const filter = !data.home && settings.whose === "mine" ? "coming" : settings.whose || "coming";
        const shown = chosen(data.parcels, filter);
        const list = element("div", "parcels-list");
        for (const parcel of shown) list.append(row(parcel, { needed, contents: settings.contents !== false, occasion: settings.occasion }));
        if (!shown.length) {
          const none = !data.home && filter === "others" ? "Set parcels_home in config.local.toml to tell your parcels from other people's" : filter === "delivered" ? "Nothing has come in the past few days" : "Nothing on its way";
          list.append(message(none));
        }
        body.replaceChildren(list);
      };
      refresh(300, draw);
    },
  });

  registerWidget("parcels-days", {
    name: "Parcels: the days ahead",
    description: "How many parcels are due on each of the coming days, as a chart a finger can read. Filling the screen, every parcel under its day.",
    accent: "var(--peach)",
    title: "Due by day",
    size: [4, 3],
    settings: [
      SHARED[0],
      { key: "days", label: "Days ahead", type: "number", default: 14, min: 5, max: 28, step: 1 },
      ...SHARED.slice(1),
    ],
    styles: `
      .parcels-days { display: flex; flex-direction: column; gap: 0.3rem; width: 100%; height: 100%; min-height: 0; }
      .parcels-days .kit-chart { flex: 1 1 0; min-height: 0; }
      .parcels-days .kit-chart-head, .parcels-full .kit-chart-head { font-size: 0.95rem; }
      .parcels-days .parcels-note { flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .parcels-full > .kit-chart { height: min(30cqh, 14rem); min-height: 9rem; }
    `,
    render(context) {
      const { body, settings, refresh, load, maximized, chart } = context;
      const source = settings.source || "parcels";
      const view = { filter: "coming" };
      const draw = async () => {
        const data = await load(source);
        const coming = chosen(data.parcels, "coming");
        const count = Math.round(Number(settings.days) || 14);
        const first = today();
        const x = [];
        const values = [];
        for (let at = 0; at < count; at += 1) {
          const day = new Date(first.getFullYear(), first.getMonth(), first.getDate() + at);
          const date = dateOf(day);
          x.push(Math.floor(day.getTime() / 1000));
          values.push(coming.filter((parcel) => parcel.arriving === date).length);
        }
        const drawn = chart("days", {
          x,
          series: [{ values, colour: "accent", label: "Parcels due", bars: true }],
          measure: "Parcels",
          every: DAY,
          window: [x[0], x[0] + count * DAY],
          range: [0, Math.max(2, ...values)],
          axes: true,
        });
        if (maximized) return body.replaceChildren(everything(context, source, data, view, draw, drawn));
        const wrap = element("div", "parcels-days");
        const undated = coming.filter((parcel) => !parcel.arriving).length;
        const late = coming.filter(overdue).length;
        const notes = [undated && `${undated} with no date yet`, late && `${late} overdue`].filter(Boolean).join(" · ");
        wrap.append(drawn);
        if (notes) wrap.append(element("div", "parcels-note", notes));
        body.replaceChildren(wrap);
      };
      refresh(300, draw);
    },
  });
}
