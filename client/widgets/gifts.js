"use strict";
// A Christmas list: the people to give to, and gift ideas for each, worked
// by touch. Each idea goes from an idea to bought to wrapped with a tap on
// its mark; a person's page holds their budget and every idea, and an idea's
// page its price and where to get it. Everything is kept in the widget's own
// hidden setting, so it stays in the dashboard's companion file at home.
// Beside it, a summary of how the shopping is going reads the same list.
{
  const PEOPLE_KEPT = 30;
  const IDEAS_KEPT = 40;
  const LONGEST = 120;
  const STATUSES = [["idea", "Idea"], ["bought", "Bought"], ["wrapped", "Wrapped"]];
  const NEXT = { idea: "bought", bought: "wrapped", wrapped: "idea" };
  const money = new Intl.NumberFormat([], { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const newId = () => Math.random().toString(36).slice(2, 10);

  // A price typed as "25", "$25" or "24.99"; nothing when it is not a price.
  function priceOf(text) {
    const value = Number(String(text ?? "").replace(/[^0-9.]/g, ""));
    return String(text ?? "").trim() && Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
  }

  // How far along one person is: ideas, gifts got, and what they cost.
  function tally(person) {
    const ideas = person.ideas ?? [];
    const got = ideas.filter((idea) => idea.status !== "idea");
    return {
      ideas: ideas.length,
      got: got.length,
      wrapped: ideas.filter((idea) => idea.status === "wrapped").length,
      spent: got.reduce((sum, idea) => sum + (idea.price ?? 0), 0),
    };
  }

  // The list as the list widget last drew it, for the summary beside it to
  // read: one copy, owned by the list.
  const shared = { people: null, listeners: new Set() };
  function publish(people) {
    shared.people = people;
    // A summary that has been drawn again since leaves its old listener here.
    for (const listener of shared.listeners) if (listener() === false) shared.listeners.delete(listener);
  }

  function field(words, node) {
    const wrap = element("label", "gifts-field");
    wrap.append(element("span", "gifts-field-label", words), node);
    return wrap;
  }

  function input(value, placeholder, mode = "text") {
    const node = element("input", "text-input");
    node.type = "text";
    node.inputMode = mode;
    node.value = value ?? "";
    node.placeholder = placeholder;
    node.maxLength = LONGEST;
    return node;
  }

  function direct(node) {
    node.dataset.direct = "";
    return node;
  }

  // The round mark beside an idea that says where it is, and moves it on.
  function statusMark(idea, onTap) {
    const mark = direct(element("button", `gifts-mark ${idea.status}`));
    mark.type = "button";
    mark.setAttribute("aria-label", `${STATUSES.find(([key]) => key === idea.status)?.[1] ?? "Idea"}: tap to move it on`);
    if (idea.status === "bought") mark.append(icon("check"));
    if (idea.status === "wrapped") mark.append(icon("gift"));
    mark.addEventListener("click", (event) => {
      event.stopPropagation();
      onTap();
    });
    return mark;
  }

  registerWidget("gift-list", {
    accent: "var(--red)",
    name: "Gift list",
    description: "The people to give to and gift ideas for each. Tap an idea's circle when it is bought, again when it is wrapped.",
    title: "Christmas list",
    size: [9, 8],
    settings: [{ key: "people", label: "People and ideas", type: "hidden", default: [] }],
    styles: `
      .gifts { display: flex; flex-direction: column; gap: 0.7rem; }
      .gifts-bar { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
      .gifts-bar .gifts-sum { flex: 1; min-width: 10rem; color: var(--muted); font-size: 0.9rem; }
      .gifts-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 0.6rem; }
      .gifts-person { display: flex; flex-direction: column; gap: 0.15rem; padding: 0.6rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--bg); min-width: 0; }
      .gifts-person.done { border-color: color-mix(in srgb, var(--green) 55%, var(--line)); }
      .gifts-head { display: flex; align-items: baseline; gap: 0.5rem; width: 100%; min-height: 2.4rem; padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .gifts-name { flex: 1; min-width: 0; font-weight: 600; font-size: 1.1rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .gifts-count { color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .gifts-progress { height: 0.35rem; border-radius: 999px; background: var(--line); overflow: hidden; margin: 0.1rem 0 0.3rem; }
      .gifts-progress span { display: block; height: 100%; background: var(--green); transition: width 0.3s ease; }
      .gifts-progress.over span { background: var(--peach); }
      .gifts-idea { display: flex; align-items: center; gap: 0.55rem; min-height: 2.6rem; border-bottom: 1px solid var(--line); }
      .gifts-idea:last-of-type { border-bottom: 0; }
      .gifts-idea-text { flex: 1; min-width: 0; min-height: 2.6rem; display: flex; align-items: center; gap: 0.5rem; padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .gifts-idea-words { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .gifts-idea.bought .gifts-idea-words, .gifts-idea.wrapped .gifts-idea-words { color: var(--muted); }
      .gifts-price { color: var(--muted); font-size: 0.85rem; font-variant-numeric: tabular-nums; }
      .gifts-mark { display: grid; place-items: center; flex: none; width: 2.2rem; height: 2.2rem; padding: 0; border: 0; background: none; cursor: pointer; }
      .gifts-mark::before { content: ""; grid-area: 1 / 1; width: 1.5rem; height: 1.5rem; border: 2px solid var(--muted); border-radius: 50%; box-sizing: border-box; }
      .gifts-mark .icon, .gifts-mark svg { grid-area: 1 / 1; width: 0.95rem; height: 0.95rem; color: var(--bg); position: relative; }
      .gifts-mark.bought::before { border-color: var(--green); background: var(--green); }
      .gifts-mark.wrapped::before { border-color: var(--red); background: var(--red); }
      .gifts-more { color: var(--muted); font-size: 0.8rem; padding: 0.3rem 0 0; }
      .gifts-none { color: var(--muted); font-size: 0.85rem; padding: 0.4rem 0; }
      .gifts-add { display: flex; gap: 0.4rem; margin-top: 0.35rem; }
      .gifts-add .text-input { flex: 1; min-width: 0; margin: 0; min-height: 2.6rem; }
      .gifts-add .button { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 2.75rem; min-height: 2.6rem; padding: 0 0.7rem; }
      .gifts-new { display: flex; gap: 0.5rem; max-width: 30rem; }
      .gifts-new .text-input { flex: 1; min-width: 0; margin: 0; min-height: 2.75rem; }
      .gifts-page { display: flex; flex-direction: column; gap: 0.9rem; max-width: 36rem; }
      .gifts-page .text-input { box-sizing: border-box; width: 100%; margin: 0; min-height: 2.8rem; }
      .gifts-field { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; }
      .gifts-field-label { color: var(--muted); font-size: 0.85rem; }
      .gifts-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.8rem; }
      .gifts-page .choice { margin: 0; }
      .gifts-section { margin-top: 0.4rem; color: var(--accent); font-size: 0.8rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
    `,
    render({ body, settings, save, detail, ask, toast, maximized }) {
      const people = () => (Array.isArray(settings.people) ? settings.people : []);
      const find = (id) => people().find((person) => person.id === id);

      // Saves the whole list, cut to its limits in the same step, and draws it.
      function write(list) {
        save({ people: list.slice(0, PEOPLE_KEPT).map((person) => ({ ...person, ideas: (person.ideas ?? []).slice(0, IDEAS_KEPT) })) });
        draw();
      }
      const change = (id, alter) => write(people().map((person) => (person.id === id ? alter(person) : person)));
      const changeIdea = (personId, ideaId, alter) => change(personId, (person) => ({ ...person, ideas: person.ideas.map((idea) => (idea.id === ideaId ? alter(idea) : idea)) }));

      function addPerson(name) {
        const clean = name.trim().slice(0, 60);
        if (!clean) return;
        if (people().length >= PEOPLE_KEPT) return toast(`The list holds ${PEOPLE_KEPT} people`);
        if (people().some((person) => person.name.toLowerCase() === clean.toLowerCase())) return toast(`${clean} is on the list already`);
        write([...people(), { id: newId(), name: clean, budget: null, ideas: [] }]);
      }

      function addIdea(personId, text) {
        const clean = text.trim().slice(0, LONGEST);
        const person = find(personId);
        if (!clean || !person) return;
        if (person.ideas.length >= IDEAS_KEPT) return toast(`${person.name} has ${IDEAS_KEPT} ideas already`);
        // "Scarf $30" takes the price off the end.
        const priced = clean.match(/^(.*?)\s*\$\s*(\d+(?:\.\d{1,2})?)$/);
        const idea = { id: newId(), text: priced?.[1] || clean, price: priced ? priceOf(priced[2]) : null, where: "", status: "idea" };
        change(personId, (other) => ({ ...other, ideas: [...other.ideas, idea] }));
      }

      // A small form: a box and a plus button.
      function adder(placeholder, onAdd, label) {
        const form = element("form", "gifts-add");
        const box = input("", placeholder);
        const button = actionButton("", () => form.requestSubmit(), "button primary");
        button.append(icon("plus"));
        button.setAttribute("aria-label", label);
        form.append(direct(box), direct(button));
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          if (!box.value.trim()) return box.focus();
          onAdd(box.value);
        });
        return form;
      }

      // One idea's page: its words, price, where to find it, and how it stands.
      const ideaPage = (personId, ideaId, after) => (content, shut) => {
        // The page beneath (a person's) is drawn again on the way back.
        const close = () => {
          shut();
          after?.();
        };
        const person = find(personId);
        const idea = person?.ideas.find((other) => other.id === ideaId);
        if (!idea) throw new Error("That idea is no longer on the list.");
        let status = idea.status;
        const text = input(idea.text, "What is it?");
        const price = input(idea.price != null ? String(idea.price) : "", "e.g. 25", "decimal");
        const where = input(idea.where, "A shop, a website, a size");
        const statuses = element("div");
        const drawStatuses = () => statuses.replaceChildren(choice(STATUSES, status, (value) => {
          status = value;
          drawStatuses();
        }));
        drawStatuses();
        const pair = element("div", "gifts-pair");
        pair.append(field("Price", price), field("Where to get it", where));
        const buttons = element("div", "button-row");
        const sure = element("div", "button-row");
        sure.hidden = true;
        buttons.append(
          actionButton("Save", () => {
            changeIdea(personId, ideaId, (old) => ({ ...old, text: text.value.trim().slice(0, LONGEST) || old.text, price: priceOf(price.value), where: where.value.trim().slice(0, LONGEST), status }));
            close();
          }, "button primary"),
          actionButton("Find it for me", () => ask(`Where can I buy "${idea.text.slice(0, LONGEST)}" as a gift, and about what does it cost? Keep it short.`)),
          actionButton("Delete", () => {
            buttons.hidden = true;
            sure.hidden = false;
          }, "button danger")
        );
        sure.append(
          element("span", "muted grow", "Take this idea off the list?"),
          actionButton("Yes, delete it", () => {
            change(personId, (other) => ({ ...other, ideas: other.ideas.filter((entry) => entry.id !== ideaId) }));
            close();
          }, "button danger"),
          actionButton("Keep it", () => {
            sure.hidden = true;
            buttons.hidden = false;
          })
        );
        const page = element("div", "gifts-page");
        page.append(field("Gift idea", text), pair, field("Where it stands", statuses), buttons, sure);
        content.append(page);
      };

      // One person's page: their budget, every idea, and adding more.
      const personPage = (personId) => (content, close) => {
        const fill = () => {
          const person = find(personId);
          if (!person) return content.replaceChildren(message("They are no longer on the list."));
          const sums = tally(person);
          const page = element("div", "gifts-page");
          page.append(
            facts([
              ["Ideas", String(sums.ideas)],
              ["Got", `${sums.got} of ${sums.ideas}`],
              ["Wrapped", String(sums.wrapped)],
              ["Spent", money.format(sums.spent)],
              ["Budget", person.budget != null ? money.format(person.budget) : undefined],
            ])
          );
          page.append(element("div", "gifts-section", "Ideas"));
          const list = element("div");
          if (!person.ideas.length) list.append(element("div", "gifts-none", "No ideas yet"));
          for (const idea of person.ideas) list.append(ideaRow(person, idea, () => fill()));
          page.append(list, adder(`An idea for ${person.name}…`, (text) => {
            addIdea(personId, text);
            fill();
          }, `Add an idea for ${person.name}`));

          page.append(element("div", "gifts-section", "About them"));
          const name = input(person.name, "Name");
          const budget = input(person.budget != null ? String(person.budget) : "", "e.g. 100", "decimal");
          const pair = element("div", "gifts-pair");
          pair.append(field("Name", name), field("Budget", budget));
          const buttons = element("div", "button-row");
          const sure = element("div", "button-row");
          sure.hidden = true;
          buttons.append(
            actionButton("Save", () => {
              change(personId, (old) => ({ ...old, name: name.value.trim().slice(0, 60) || old.name, budget: priceOf(budget.value) }));
              toast("Saved");
              fill();
            }, "button primary"),
            actionButton("Suggest ideas", () => {
              const have = person.ideas.map((idea) => idea.text).join(", ").slice(0, 300);
              ask(`Suggest a few Christmas gift ideas for ${person.name}${person.budget ? `, about ${money.format(person.budget)} in all` : ""}.${have ? ` The ideas so far are ${have}.` : ""} Ask me about them if you need to, then add the ones I like to their list on the Christmas dashboard.`);
            }),
            actionButton("Take them off", () => {
              buttons.hidden = true;
              sure.hidden = false;
            }, "button danger")
          );
          sure.append(
            element("span", "muted grow", `${person.name} and every idea for them will go.`),
            actionButton("Yes, take them off", () => {
              write(people().filter((other) => other.id !== personId));
              close();
            }, "button danger"),
            actionButton("Keep them", () => {
              sure.hidden = true;
              buttons.hidden = false;
            })
          );
          page.append(pair, buttons, sure);
          content.replaceChildren(page);
        };
        fill();
      };

      function ideaRow(person, idea, after) {
        const row = element("div", `gifts-idea ${idea.status}`);
        const open = direct(element("button", "gifts-idea-text"));
        open.type = "button";
        open.append(element("span", "gifts-idea-words", idea.text));
        if (idea.price != null) open.append(element("span", "gifts-price", money.format(idea.price)));
        open.addEventListener("click", () => detail(idea.text, ideaPage(person.id, idea.id, after)));
        row.append(
          statusMark(idea, () => {
            changeIdea(person.id, idea.id, (old) => ({ ...old, status: NEXT[old.status] ?? "bought" }));
            after?.();
          }),
          open
        );
        return row;
      }

      function draw() {
        const list = people();
        publish(list);
        const wrap = element("div", "gifts");
        const all = list.map(tally);
        const done = all.filter((sums) => sums.got > 0).length;
        const spent = all.reduce((sum, sums) => sum + sums.spent, 0);
        const bar = element("div", "gifts-bar");
        bar.append(element("span", "gifts-sum", list.length ? `${done} of ${list.length} ${list.length === 1 ? "person has" : "people have"} a gift · ${money.format(spent)} spent` : "Add the people you are giving to, then ideas for each."));
        wrap.append(bar);

        const grid = element("div", "gifts-grid");
        const room = maximized ? IDEAS_KEPT : 4;
        for (const person of list) {
          const sums = tally(person);
          const card = element("div", sums.ideas && sums.got === sums.ideas ? "gifts-person done" : "gifts-person");
          const head = direct(element("button", "gifts-head"));
          head.type = "button";
          const count = person.budget != null ? `${money.format(sums.spent)} of ${money.format(person.budget)}` : sums.ideas ? `${sums.got} of ${sums.ideas} got` : "";
          head.append(element("span", "gifts-name", person.name), element("span", "gifts-count", count));
          head.addEventListener("click", () => detail(person.name, personPage(person.id)));
          card.append(head);
          // Against the budget where there is one; otherwise ideas got.
          const share = person.budget ? sums.spent / person.budget : sums.ideas ? sums.got / sums.ideas : 0;
          const progress = element("div", share > 1 ? "gifts-progress over" : "gifts-progress");
          const filled = element("span");
          filled.style.width = `${Math.min(share, 1) * 100}%`;
          progress.append(filled);
          card.append(progress);
          for (const idea of person.ideas.slice(0, room)) card.append(ideaRow(person, idea));
          if (person.ideas.length > room) card.append(element("div", "gifts-more", `and ${person.ideas.length - room} more`));
          if (!person.ideas.length) card.append(element("div", "gifts-none", "No ideas yet"));
          card.append(adder("Add an idea…", (text) => addIdea(person.id, text), `Add an idea for ${person.name}`));
          grid.append(card);
        }
        if (list.length) wrap.append(grid);

        const newPerson = adder("Add a person…", addPerson, "Add a person");
        newPerson.className = "gifts-new";
        newPerson.querySelector(".button svg, .button .icon")?.replaceWith(icon("user-plus"));
        wrap.append(newPerson);
        body.replaceChildren(wrap);
      }
      draw();
    },
  });

  // How the shopping is going: people with a gift, money spent against the
  // budgets, and each person's share, read from the list beside it.
  registerWidget("gift-progress", {
    accent: "var(--green)",
    name: "Gift shopping progress",
    description: "How the Christmas shopping is going, from the gift list on the same dashboard.",
    title: "Shopping",
    size: [3, 6],
    settings: [],
    styles: `
      .giftp { display: flex; flex-direction: column; gap: 0.5rem; }
      .giftp-figure { font-size: max(1.8rem, min(16cqh, 22cqw)); font-weight: 300; line-height: 1; font-variant-numeric: tabular-nums; }
      .giftp-under { color: var(--muted); font-size: max(0.8rem, min(5cqh, 6cqw)); }
      .giftp .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .giftp-row { display: flex; flex-direction: column; gap: 0.2rem; padding: 0.3rem 0; }
      .giftp-line { display: flex; gap: 0.5rem; align-items: baseline; }
      .giftp-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .giftp-of { color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; }
      .giftp-bar { height: 0.3rem; border-radius: 999px; background: var(--line); overflow: hidden; }
      .giftp-bar span { display: block; height: 100%; background: var(--green); }
      .giftp-bar.none span { background: none; }
    `,
    render({ body, number, maximized, every }) {
      const draw = () => {
        if (!body.isConnected && body.childNodes.length) return false;
        const list = shared.people;
        if (!list) return;
        if (!list.length) return body.replaceChildren(message("Nobody on the list yet"));
        const all = list.map((person) => ({ person, sums: tally(person) }));
        const done = all.filter(({ sums }) => sums.got > 0).length;
        const spent = all.reduce((sum, { sums }) => sum + sums.spent, 0);
        const budget = list.reduce((sum, person) => sum + (person.budget ?? 0), 0);
        const ideas = all.reduce((sum, { sums }) => sum + sums.ideas, 0);
        const got = all.reduce((sum, { sums }) => sum + sums.got, 0);
        const wrapped = all.reduce((sum, { sums }) => sum + sums.wrapped, 0);
        const wrap = element("div", "giftp");
        const figure = element("div", "giftp-figure");
        figure.append(number("done", done), ` of ${list.length}`);
        wrap.append(figure, element("div", "giftp-under", "have a gift"));
        wrap.append(facts([
          ["Spent", money.format(spent)],
          ["Budget", budget ? money.format(budget) : undefined],
          ["Got", `${got} of ${ideas}`],
          ["Wrapped", String(wrapped)],
        ]));
        for (const { person, sums } of all.slice(0, maximized ? PEOPLE_KEPT : 12)) {
          const row = element("div", "giftp-row");
          const line = element("div", "giftp-line");
          line.append(element("span", "giftp-name", person.name), element("span", "giftp-of", person.budget ? `${money.format(sums.spent)} of ${money.format(person.budget)}` : `${sums.got} of ${sums.ideas}`));
          const share = person.budget ? sums.spent / person.budget : sums.ideas ? sums.got / sums.ideas : 0;
          const bar = element("div", share ? "giftp-bar" : "giftp-bar none");
          const filled = element("span");
          filled.style.width = `${Math.min(share, 1) * 100}%`;
          bar.append(filled);
          row.append(line, bar);
          wrap.append(row);
        }
        body.replaceChildren(wrap);
      };
      shared.listeners.add(draw);
      // The list may be drawn after this one; look again until it has been.
      every(1000, () => {
        if (!body.childNodes.length) draw();
      });
      draw();
    },
  });
}
