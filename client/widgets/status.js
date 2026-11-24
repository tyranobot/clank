"use strict";
// Whether outside services are up, from sources of kind "service_status"
// (each one a service's own status page, shaped alike by the source). One
// widget shows one service; another counts them all. Filling the screen shows
// the service's parts, what is wrong and what is planned, and each of those
// answers a tap.
{
  // How bad a state is, whatever word the status page uses for it:
  // 0 running, 1 being worked on, 2 some trouble, 3 down.
  const LEVELS = {
    none: 0, operational: 0, resolved: 0, completed: 0,
    maintenance: 1, under_maintenance: 1, scheduled: 1, in_progress: 1, verifying: 1,
    minor: 2, degraded: 2, degraded_performance: 2, partial_outage: 2, investigating: 2, identified: 2, monitoring: 2,
    major: 3, critical: 3, downtime: 3, major_outage: 3,
  };
  const CLASSES = ["ok", "work", "warn", "bad"];
  const WORDS = ["Running", "Maintenance", "Some trouble", "Down"];
  const levelOf = (state) => LEVELS[String(state ?? "").toLowerCase()] ?? 2;
  const plain = (state) => String(state ?? "").replaceAll("_", " ");
  const moment = (text) => {
    const at = Date.parse(text ?? "");
    return Number.isFinite(at) ? at : null;
  };
  const dayTime = new Intl.DateTimeFormat([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  // What a service's reply comes to: how bad things are, and in a few words why.
  function standing(data) {
    const incidents = data.incidents ?? [];
    const troubled = data.troubled ?? (data.parts ?? []).filter((part) => levelOf(part.state) > 0);
    // A page with no overall word (one that only lists what is wrong) is
    // judged by whether anything is listed.
    const stated = data.state === undefined ? (incidents.length ? 2 : 0) : levelOf(data.state);
    // Something open that the page itself calls no trouble still counts for a little.
    const open = incidents.map((incident) => Math.max(incident.impact ? levelOf(incident.impact) : 2, 1));
    const level = Math.max(stated, ...troubled.map((part) => levelOf(part.state)), ...open);
    let why = `${(data.parts ?? []).length || "All"} parts running`;
    if (incidents.length) why = incidents[0].name;
    else if (troubled.length) why = troubled.slice(0, 3).map((part) => part.name).join(", ");
    else if (!(data.parts ?? []).length) why = "Nothing reported wrong";
    // The lowest level is planned work, unless something is open.
    const word = level === 1 && incidents.length ? "Minor issue" : WORDS[level];
    return { level, word, why, incidents, troubled };
  }

  function dot(level) {
    return element("span", `status-dot ${CLASSES[level]}`);
  }

  // One thing that is wrong, in full: what a tap on it opens.
  function incidentPage(incident, link, open) {
    return (content) => {
      const started = moment(incident.started);
      content.append(
        facts([
          ["Now", plain(incident.state)],
          ["How bad", plain(incident.impact)],
          ["Began", started ? `${dayTime.format(started)} (${timeAgo(started)})` : undefined],
          ["Affects", (incident.parts ?? []).join(", ")],
        ])
      );
      const updates = incident.updates ?? [];
      const rows = element("div");
      rows.append(
        ...updates.map((update) => {
          const main = element("span");
          main.append(element("strong", "", `${plain(update.state)}  `), update.words ?? "");
          return listRow({ main, aside: moment(update.at) ? timeAgo(moment(update.at)) : "", clamp: false });
        })
      );
      content.append(updates.length ? rows : element("p", "muted", "The status page gives no more than this."));
      const address = incident.link || link;
      if (address) {
        const buttons = element("div", "button-row");
        buttons.append(actionButton("Open the status page", () => open(address), "button primary"));
        content.append(buttons);
      }
    };
  }

  // One part of a service in full, with its recent days where the page keeps them.
  function partPage(part) {
    return (content) => {
      content.append(
        facts([
          ["Now", plain(part.state)],
          ["Up over the last three months", typeof part.uptime === "number" ? `${(part.uptime * 100).toFixed(2)}%` : undefined],
        ])
      );
      if (part.days?.length) {
        const strip = element("div", "status-days");
        strip.append(...part.days.map((state) => element("span", CLASSES[levelOf(state)])));
        content.append(element("div", "status-heading", `The last ${part.days.length} days, oldest first`), strip);
      } else {
        content.append(element("p", "muted", "This status page does not publish a history for its parts."));
      }
    };
  }

  // Everything a service says of itself: built into a widget that fills the
  // screen, and into the page a tap on a service in the summary opens.
  function serviceView(data, link, { detail, open }) {
    const { level, word, why, incidents, troubled } = standing(data);
    const wrap = element("div", "status-full");
    const head = element("div", `status-state ${CLASSES[level]}`);
    head.append(dot(level), word);
    wrap.append(head, element("div", "status-why", data.words && level ? data.words : why));
    if (incidents.length) {
      const rows = element("div");
      rows.append(
        ...incidents.map((incident) =>
          listRow({ figure: dot(Math.max(levelOf(incident.impact ?? incident.state), 1)), main: incident.name, aside: moment(incident.started) ? timeAgo(moment(incident.started)) : "", onTap: () => detail(incident.name, incidentPage(incident, link, open)) })
        )
      );
      wrap.append(element("div", "status-heading", "What is wrong"), rows);
    }
    const planned = data.planned ?? [];
    if (planned.length) {
      const rows = element("div");
      rows.append(...planned.map((work) => listRow({ figure: dot(1), main: work.name, aside: moment(work.starts) ? dayTime.format(moment(work.starts)) : plain(work.state) })));
      wrap.append(element("div", "status-heading", "Planned work"), rows);
    }
    // Parts in trouble first, then the rest as the page orders them.
    const named = new Set(troubled.map((part) => part.name));
    const parts = [...troubled, ...(data.parts ?? []).filter((part) => !named.has(part.name))];
    if (parts.length) {
      const rows = element("div");
      rows.append(
        ...parts.map((part) =>
          listRow({
            figure: dot(levelOf(part.state)),
            main: part.name,
            aside: typeof part.uptime === "number" ? `${(part.uptime * 100).toFixed(2)}%` : plain(part.state),
            onTap: () => detail(part.name, partPage(part)),
          })
        )
      );
      wrap.append(element("div", "status-heading", "Its parts"), rows);
    }
    if (link) {
      const buttons = element("div", "button-row");
      buttons.append(actionButton("Open the status page", () => open(link), "button primary"));
      wrap.append(buttons);
    }
    return wrap;
  }

  const STYLES = `
    .status-dot { display: inline-block; flex: none; width: 0.62em; height: 0.62em; margin-right: 0.45em; border-radius: 50%; background: var(--green); }
    .status-dot.work { background: var(--blue); }
    .status-dot.warn { background: var(--peach); }
    .status-dot.bad { background: var(--red); }
    .status-tile { display: flex; flex-direction: column; justify-content: center; height: 100%; min-height: 0; }
    .status-state { display: flex; align-items: center; font-size: min(30cqh, 11cqw); font-weight: 500; line-height: 1.15; white-space: nowrap; }
    .status-state.work { color: var(--blue); }
    .status-state.warn { color: var(--peach); }
    .status-state.bad { color: var(--red); }
    .status-why { margin-top: 0.3em; color: var(--muted); font-size: max(0.85rem, min(13cqh, 5.5cqw)); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    .status-full .status-state { font-size: min(9cqh, 7cqw); }
    .status-full .status-why { font-size: min(4.5cqh, 3.4cqw); -webkit-line-clamp: 4; }
    .status-full .list-row { align-items: center; }
    .status-full .button-row { margin-top: 1.2rem; }
    .status-heading { margin: 1.2rem 0 0.4rem; color: var(--muted); font-size: 0.85rem; font-weight: 600; }
    .status-days { display: flex; gap: 2px; height: 2.4rem; }
    .status-days span { flex: 1; border-radius: 2px; background: var(--green); }
    .status-days .work { background: var(--blue); }
    .status-days .warn { background: var(--peach); }
    .status-days .bad { background: var(--red); }
    .status-count { font-size: min(34cqh, 9cqw); font-weight: 300; line-height: 1.1; }
    .status-count.warn { color: var(--peach); }
    .status-count.bad { color: var(--red); }
    .status-band { display: flex; align-items: center; gap: 5cqw; height: 100%; min-height: 0; }
    .status-band-list { flex: 1; min-width: 0; color: var(--muted); font-size: max(0.9rem, min(14cqh, 2.4cqw)); }
    .status-band-list strong { color: var(--text); font-weight: 600; }
  `;

  registerWidget("service-status", {
    name: "Service status",
    description: "Whether one outside service is up, from its own status page. Fill the screen for its parts, what is wrong and what is planned.",
    accent: "var(--green)",
    size: [3, 2],
    settings: [{ key: "source", label: "Service", type: "source", kind: "service_status" }],
    styles: STYLES,
    render(context) {
      const { body, settings, refresh, load, sources, setTitle, maximized, notice } = context;
      let before = null;
      refresh(120, async () => {
        const known = await sources("service_status");
        const service = known.find((source) => source.name === settings.source) ?? known[0];
        if (!service) throw new Error("No status pages are configured");
        setTitle(service.label);
        const data = await load(service.name);
        const { level, word, why } = standing(data);
        // Trouble that was not there a moment ago is worth a glance.
        if (before !== null && level > before) notice();
        before = level;
        if (maximized) return body.replaceChildren(serviceView(data, data.url || data.page, context));
        const tile = element("div", "status-tile");
        const state = element("div", `status-state ${CLASSES[level]}`);
        state.append(dot(level), word);
        tile.append(state, element("div", "status-why", why));
        body.replaceChildren(tile);
      });
    },
  });

  registerWidget("status-summary", {
    name: "Services at a glance",
    description: "How many of a set of outside services are running, and which are not. Fill the screen for every one, and tap one for its parts.",
    accent: "var(--green)",
    title: "Services",
    size: [12, 2],
    settings: [{ key: "sources", label: "Services to count (none means all)", type: "sources", kind: "service_status", default: [] }],
    styles: STYLES,
    render(context) {
      const { body, settings, refresh, load, sources, detail, maximized, number, notice } = context;
      let before = null;
      refresh(120, async () => {
        const known = await sources("service_status");
        const chosen = settings.sources?.length ? known.filter((source) => settings.sources.includes(source.name)) : known;
        if (!chosen.length) throw new Error("No status pages are configured");
        const read = await Promise.allSettled(chosen.map((service) => load(service.name)));
        const all = chosen.map((service, at) => {
          const data = read[at].status === "fulfilled" ? read[at].value : null;
          // A status page that cannot be read says nothing either way.
          return { service, data, ...(data ? standing(data) : { level: 1, why: "Its status page could not be read" }) };
        });
        const off = all.filter((one) => one.level >= 2).sort((a, b) => b.level - a.level);
        const worst = Math.max(0, ...off.map((one) => one.level));
        if (before !== null && off.length > before) notice();
        before = off.length;
        const openService = (one) => detail(one.service.label, (content) => content.replaceChildren(one.data ? serviceView(one.data, one.data.url || one.data.page, context) : message(one.why)));

        if (maximized) {
          const rows = element("div", "status-full");
          rows.append(
            ...[...all].sort((a, b) => b.level - a.level).map((one) => listRow({ figure: dot(one.level), main: one.service.label, aside: one.level ? one.why : "Running", onTap: () => openService(one) }))
          );
          return body.replaceChildren(rows);
        }
        const band = element("div", "status-band");
        const count = element("div", `status-count ${CLASSES[worst] === "ok" ? "" : CLASSES[worst]}`.trim());
        if (off.length) count.append(number("off", off.length), ` of ${all.length} in trouble`);
        else count.append(`All ${all.length} running`);
        const list = element("div", "status-band-list");
        if (off.length) {
          off.slice(0, 3).forEach((one, at) => {
            if (at) list.append(element("br"));
            list.append(element("strong", "", one.service.label), `  ${one.why}`);
          });
        } else {
          list.append("Checked every two minutes against each service's own status page.");
        }
        band.append(count, list);
        body.replaceChildren(band);
      });
    },
  });
}
