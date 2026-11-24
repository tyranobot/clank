"use strict";
// Important email: who wrote, about what, and Gmail's short preview of it.
// The list comes from a "mail" source (a Gmail search read through the mail
// bridge), so what counts as important is the source's search in the config.
// Filling the screen, a row can be tapped to read the whole conversation,
// which is fetched then and shown as plain words: no pictures, no live links.
{
  registerWidget("mail", {
    name: "Important email",
    description: "Recent email that Gmail marks important or you have starred: sender, subject and a preview. Filling the screen, tap one to read it.",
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
      button.mail-row { color: inherit; font: inherit; text-align: left; }
      .mail-read { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
      .mail-read-bar { display: flex; align-items: center; gap: 0.8rem; margin-bottom: 0.6rem; }
      .mail-read-subject { flex: 1; min-width: 0; font-size: 1.25rem; font-weight: 600; }
      .mail-read-all { flex: 1; min-height: 0; overflow-y: auto; }
      .mail-letter { padding: 0.9rem 0; border-top: 1px solid var(--line); }
      .mail-letter-top { display: flex; align-items: baseline; gap: 0.6rem; margin-bottom: 0.5rem; }
      .mail-letter-from { flex: 1; min-width: 0; font-weight: 600; }
      .mail-letter-text { max-width: 46rem; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
    `,
    render({ body, settings, refresh, load, sources, action, toast, maximized, number, notice }) {
      // The newest message when last drawn, to tell when another arrives.
      let newest = null;
      // The conversation being read, while one is: {item, thread, error}.
      let reading = null;

      function drawReading() {
        const wrap = element("div", "mail-read");
        const bar = element("div", "mail-read-bar");
        const back = actionButton("", () => {
          reading = null;
          draw().catch((error) => body.replaceChildren(message(error.message)));
        }, "icon-button");
        back.setAttribute("aria-label", "Back to the list");
        back.append(icon("arrow-left"));
        bar.append(back, element("div", "mail-read-subject", reading.thread?.subject ?? reading.item.subject));
        const all = element("div", "mail-read-all");
        // The words of an email are for the person reading, not for Clank.
        all.dataset.unreported = "";
        if (reading.error) all.append(message(reading.error));
        else if (!reading.thread) all.append(message("Fetching the email"));
        else {
          if (reading.thread.left_out) all.append(element("div", "summary-note", `${reading.thread.left_out} earlier messages are not shown`));
          for (const letter of reading.thread.messages) {
            const block = element("div", "mail-letter");
            const top = element("div", "mail-letter-top");
            top.append(element("span", "mail-letter-from", letter.from));
            if (letter.received) top.append(element("span", "mail-when", timeAgo(new Date(letter.received).getTime())));
            block.append(top, element("div", "mail-letter-text", letter.text || "This message has no words in it."));
            all.append(block);
          }
        }
        wrap.append(bar, all);
        body.replaceChildren(wrap);
        // The newest message is the one wanted; the rest lead up to it.
        if (reading.thread?.messages.length > 1) all.lastElementChild.scrollIntoView({ block: "start" });
      }

      async function open(item) {
        const mine = (reading = { item, thread: null, error: null });
        drawReading();
        try {
          mine.thread = await action(await mailbox(), "read", { id: item.id });
        } catch (error) {
          mine.error = error.message;
        }
        if (reading === mine) drawReading();
      }
      async function mailbox() {
        const available = await sources("mail");
        const chosen = settings.source ? available.find((source) => source.name === settings.source) : available[0];
        if (!chosen) throw new Error("No mailbox is set up. See tools/google-mail-bridge.gs.");
        return chosen.name;
      }

      async function draw() {
        const data = await load(await mailbox());
        // New mail does not take the page away from someone reading.
        if (reading) return;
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
          const row = element(maximized ? "button" : "div", `list-row mail-row${item.unread ? " unread" : ""}`);
          if (maximized) {
            row.type = "button";
            row.addEventListener("click", () => open(item));
          }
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
