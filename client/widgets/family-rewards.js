"use strict";
// The family's rewards, beside its tasks (client/widgets/family-tasks.js):
// the stars each person has earned by doing chores, and what the stars are
// saved toward. A reward shows how far its person has to go, and a Redeem
// button once they have enough, which spends the stars.
{
  const REWARDS_KEPT = 40;
  const SPENT_KEPT = 30;

  let built = null;
  const rewards = () => (built ??= build(window.familyKit));

  function build(kit) {
    const { isoDay, newId, familyOf, avatar, direct, switchOf, line, field, roundButton, profilePicker, shortDate, parseMoment } = kit;

    function storeOf(context) {
      const keeper = context.kept("family-rewards");
      const kept = keeper?.settings ?? {};
      return { rewards: Array.isArray(kept.rewards) ? kept.rewards : [], spent: Array.isArray(kept.spent) ? kept.spent : [], save: (patch) => keeper?.save(patch) };
    }

    function render(context) {
      const { body, refresh, detail, toast } = context;
      let fam = null;
      let store = null;
      let bank = null;

      // Stars are kept with the tasks that earn them.
      const starsOf = (id) => bank?.stars[id] ?? 0;
      function setStars(id, count) {
        const now = window.familyTasks.storeOf(context);
        now.save({ stars: { ...now.stars, [id]: Math.max(0, Math.round(count)) } });
      }

      const rewardBox = (reward) => (content, close) => {
        const title = element("input", "text-input");
        title.type = "text";
        title.maxLength = 60;
        title.placeholder = "What is the reward?";
        title.value = reward?.title ?? "";
        const cost = element("input", "text-input fam-every");
        cost.type = "number";
        cost.min = "1";
        cost.max = "999";
        cost.inputMode = "numeric";
        cost.value = String(reward?.stars ?? 10);
        const who = profilePicker(fam, reward?.who ?? [], fam.people);
        let again = Boolean(reward?.again);
        const costRow = element("div", "fam-repeat-how");
        costRow.append(cost, icon("star"), element("span", "muted", "to earn it"));
        const form = element("div", "fam-form");
        form.append(field("Reward", title), field("Stars", costRow), field("For", who.node), line("Recurring: it can be earned again after each time", switchOf(again, (on) => (again = on), "Recurring")));
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton(reward ? "Save" : "Add", () => {
            const called = title.value.trim().slice(0, 60);
            const ids = who.picked();
            if (!called) return title.focus();
            if (!ids.length) return toast("Pick who the reward is for");
            const next = { id: reward?.id ?? newId("w", store.rewards.map((other) => other.id)), title: called, stars: Math.min(999, Math.max(1, Math.round(Number(cost.value)) || 1)), who: ids, again };
            store.save({ rewards: (reward ? store.rewards.map((other) => (other.id === reward.id ? next : other)) : [...store.rewards, next]).slice(-REWARDS_KEPT) });
            close();
            draw();
          }, "button primary")
        );
        if (reward) {
          buttons.append(
            actionButton("Delete", () => {
              store.save({ rewards: store.rewards.filter((other) => other.id !== reward.id) });
              close();
              draw();
            }, "button danger")
          );
        }
        content.append(form, buttons);
        if (!reward) title.focus();
      };

      // A person's stars, to give or take away by hand.
      const starsBox = (profile) => (content, close) => {
        let count = starsOf(profile.id);
        const shown = element("div", "rw-big");
        const show = () => shown.replaceChildren(icon("star"), String(count));
        show();
        const row = element("div", "button-row");
        for (const step of [-5, -1, 1, 5]) {
          row.append(actionButton(step > 0 ? `+${step}` : String(step), () => {
            count = Math.max(0, count + step);
            show();
          }));
        }
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Save", () => {
            setStars(profile.id, count);
            close();
            draw();
          }, "button primary")
        );
        content.append(shown, row, buttons);
        const lately = store.spent.filter((entry) => entry.who === profile.id).slice(-5).reverse();
        if (lately.length) content.append(element("div", "muted fam-small", `Redeemed lately: ${lately.map((entry) => `${entry.title} (${shortDate.format(parseMoment(entry.on))})`).join(", ")}`));
      };

      function redeem(reward, profile) {
        setStars(profile.id, starsOf(profile.id) - reward.stars);
        const spent = [...store.spent, { title: reward.title, who: profile.id, stars: reward.stars, on: isoDay(new Date()) }].slice(-SPENT_KEPT);
        // One that is not recurring is finished for this person.
        const left = reward.again ? store.rewards : store.rewards.map((other) => (other.id === reward.id ? { ...other, who: other.who.filter((id) => id !== profile.id) } : other)).filter((other) => other.who.length);
        store.save({ rewards: left, spent });
        toast(`${profile.name} redeemed ${reward.title}`);
        draw();
      }

      function draw() {
        fam = familyOf(context);
        store = storeOf(context);
        bank = window.familyTasks?.storeOf(context) ?? { stars: {} };
        const wrap = direct(element("div", "fam rw"));
        const bar = element("div", "fam-bar");
        const titles = element("div", "fam-titles");
        titles.append(element("div", "fam-title", "Rewards"));
        const add = direct(actionButton("Add", () => detail("Add reward", rewardBox(null)), "button primary"));
        add.prepend(icon("plus"));
        bar.append(titles, add);
        const columns = element("div", "tk-columns");
        columns.dataset.noswipe = "";
        for (const profile of fam.peopleShown) {
          const card = element("div", "tk-col");
          const head = direct(element("button", "tk-col-head"));
          head.type = "button";
          const stars = element("span", "tk-stars rw-stars");
          stars.append(icon("star"), String(starsOf(profile.id)));
          head.append(avatar(profile), element("span", "tk-name", profile.name), stars);
          head.addEventListener("click", () => detail(`${profile.name}'s stars`, starsBox(profile)));
          card.append(head);
          const mine = store.rewards.filter((reward) => reward.who.includes(profile.id));
          for (const reward of mine) {
            const have = Math.min(starsOf(profile.id), reward.stars);
            const one = element("div", "rw-reward");
            const name = direct(element("button", "rw-name", reward.title));
            name.type = "button";
            name.addEventListener("click", () => detail("Edit reward", rewardBox(reward)));
            const meter = element("div", "rw-meter");
            const fill = element("span");
            fill.style.width = `${(have / reward.stars) * 100}%`;
            meter.append(fill);
            one.append(name, meter);
            if (have >= reward.stars) {
              const button = direct(actionButton(`Redeem ${reward.stars}`, () => redeem(reward, profile), "button primary rw-redeem"));
              button.prepend(icon("star"));
              one.append(button);
            } else {
              one.append(element("div", "muted fam-small", `${have} of ${reward.stars} stars`));
            }
            card.append(one);
          }
          if (!mine.length) card.append(element("div", "muted tk-none", "No rewards yet"));
          columns.append(card);
        }
        wrap.append(bar, columns);
        body.replaceChildren(wrap);
      }

      refresh(600, draw);
    }

    return { render };
  }

  registerWidget("family-rewards", {
    accent: "var(--yellow)",
    name: "Family rewards",
    description: "The stars each person has earned from their chores, and the rewards they are saving toward, redeemed with a tap.",
    title: "",
    size: [12, 8],
    settings: [
      { key: "rewards", label: "Rewards", type: "hidden", default: [] },
      { key: "spent", label: "Rewards redeemed lately", type: "hidden", default: [] },
    ],
    styles: `
      .rw-stars { font-size: 1rem; }
      .rw-reward { display: flex; flex-direction: column; gap: 0.35rem; padding: 0.6rem; border-radius: 0.7rem; background: color-mix(in srgb, var(--text) 6%, transparent); }
      .rw-name { padding: 0; border: 0; background: none; color: var(--text); font: inherit; font-weight: 600; text-align: left; cursor: pointer; }
      .rw-meter { height: 0.45rem; border-radius: 999px; background: var(--line); overflow: hidden; }
      .rw-meter span { display: block; height: 100%; border-radius: 999px; background: var(--yellow); transition: width 0.3s ease; }
      .button.rw-redeem { display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem; }
      .rw-big { display: flex; align-items: center; justify-content: center; gap: 0.5rem; color: var(--yellow); font-size: 2.4rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    `,
    render: (context) => rewards().render(context),
  });
}
