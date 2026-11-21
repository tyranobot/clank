"use strict";
// Important email: who wrote, about what, and Gmail's short preview of it.
// The list comes from a "mail" source (a Gmail search read through the mail
// bridge), so what counts as important is the source's search in the config.
{
  registerWidget("mail", {
    name: "Important email",
    description: "Recent email that Gmail marks important or you have starred: sender, subject and a preview.",
    accent: "var(--blue)",
    title: "Important email",
    size: [5, 4],
    settings: [
      { key: "source", label: "Mailbox", type: "source", kind: "mail" },
      { key: "count", label: "How many to show", type: "number", default: 6, min: 1, max: 15, step: 1 },
      { key: "previews", label: "Show a preview of each", type: "toggle", default: true },
      { key: "unread_only", label: "Only unread", type: "toggle", default: false },
    ],
    styles: `
      .mail { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .mail-bar { display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.3rem; }
      .mail-list { flex: 1; min-height: 0; overflow: hidden; }
      .maximized .mail-list { overflow-y: auto; }
      .mail-row { align-items: flex-start; }
      .mail-dot { flex: none; width: 0.5rem; height: 0.5rem; margin-top: 0.45rem; border-radius: 50%; background: transparent; }
      .mail-row.unread .mail-dot { background: var(--accent); }
      .mail-top { display: flex; align-items: baseline; gap: 0.5rem; }
      .mail-from { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
      .mail-row.unread .mail-from { color: var(--text); font-weight: 600; }
      .mail-when { flex: none; color: var(--muted); font-size: 0.75rem; }
      .mail-subject { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .mail-preview { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 2; -webkit-box-orient: vertical; color: var(--muted); font-size: 0.85rem; }
      .maximized .mail-subject { white-space: normal; }
      .maximized .mail-preview { -webkit-line-clamp: 4; }
      .mail-star { color: var(--yellow); }
    `,
    render({ body, settings, refresh, load, sources, action, toast, maximized, number, notice }) {
      // The newest message when last drawn, to tell when another arrives.
      let newest = null;
      async function mailbox() {
        const available = await sources("mail");
        const chosen = settings.source ? available.find((source) => source.name === settings.source) : available[0];
        if (!chosen) throw new Error("No mailbox is set up. See tools/google-mail-bridge.gs.");
        return chosen.name;
      }

      async function draw() {
        const data = await load(await mailbox());
        const wanted = data.messages.filter((item) => !settings.unread_only || item.unread);
        const shown = wanted.slice(0, maximized ? MAXIMIZED_COUNT : settings.count);
        const unread = wanted.filter((item) => item.unread).length;
        const wrap = element("div", "mail");
        const bar = element("div", "mail-bar");
        const refreshButton = actionButton("Refresh", async () => {
          refreshButton.disabled = true;
          refreshButton.textContent = "Refreshing…";
          try {
            await action(await mailbox(), "refresh");
          } catch {
            toast("The mailbox could not be refreshed");
          }
          await draw().catch((error) => body.replaceChildren(message(error.message)));
        });
        const count = element("span", "summary-note grow");
        if (unread) count.append(icon("mail"), " ", number("unread", unread), " unread");
        else count.append(icon("mail-open"), " All read");
        bar.append(count, refreshButton);
        // New mail is the thing worth a glance.
        if (newest !== null && wanted[0] && wanted[0].id !== newest && wanted[0].unread) notice();
        newest = wanted[0]?.id ?? newest ?? "";
        const list = element("div", "mail-list");
        for (const item of shown) {
          const row = element("div", `list-row mail-row${item.unread ? " unread" : ""}`);
          const text = element("span", "grow");
          const top = element("span", "mail-top");
          const from = element("span", "mail-from", item.from);
          if (item.messages > 1) from.textContent += ` (${item.messages})`;
          top.append(from);
          if (item.starred) top.append(icon("star", "mail-star"));
          if (item.received) top.append(element("span", "mail-when", timeAgo(new Date(item.received).getTime())));
          text.append(top, element("span", "mail-subject", item.subject));
          if (settings.previews && item.preview) text.append(element("span", "mail-preview", item.preview));
          row.append(element("span", "mail-dot"), text);
          list.append(row);
        }
        if (!shown.length) list.append(message("Nothing important right now"));
        wrap.append(bar, list);
        body.replaceChildren(wrap);
      }

      refresh(300, draw);
    },
  });
}
