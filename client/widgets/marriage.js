"use strict";
// Getting legally married in Pennsylvania ahead of a wedding, for a soldier,
// usually with a self-uniting license signed at home: every step
// from choosing the kind of license to the Army's paperwork and changing a
// name afterwards, as a checklist that knows when each step is due from the
// signing date. The steps follow Pennsylvania's law (23 Pa.C.S. Chapter
// 13), Allegheny County's Department of Court Records and the Army's
// new-marriage checklist, as they stood in November 2026; each office has the
// final word.
//
// marriage-steps holds the signing date and what is done. marriage-next and
// marriage-dates read those from it, so there is one copy. (The setting keeps
// its first name, "ceremony", so that nothing already entered is lost.)
{
  const COUNTY_PAGE = "https://www.alleghenycounty.us/Government/Records/Marriage-Records/Marriage-License-Application";
  const RECORDS_PAGE = "https://www.alleghenycounty.us/Government/Records/Marriage-Records";
  const MILCONNECT = "https://milconnect.dmdc.osd.mil/";
  // The county's own portal, where the application, the return and the
  // records are each done online.
  const PORTAL = "https://dcr.alleghenycounty.us/Civil/Marriage/MarriageLogin.aspx";
  const RETURN_PAGE = "https://www.alleghenycounty.us/Government/Records/Marriage-Records/Marriage-License-Application/Marriage-Return";
  const ORPHANS_COURT = "https://www.alleghenycounty.us/Government/Court-Related/Wills-and-Orphans";
  const IPPSA = "https://hr.ippsa.army.mil/";
  const ID_CARD_OFFICE = "https://idco.dmdc.osd.mil/idco/";
  const DD1172 = "https://www.esd.whs.mil/Directives/forms/dd1000_1499/DD1172-2/";
  const DAY = 86400000;
  // A license is valid for 60 days from issue, and is issued on the third day
  // after applying. Applying eight days ahead leaves the post time to bring
  // it; four days ahead is the last chance, collecting it in person.
  const VALID_DAYS = 60;
  const WAIT_DAYS = 3;
  const APPLY_FROM = -(VALID_DAYS - 2);
  const APPLY_BY = -8;
  const LAST_APPLY = -4;
  // The last day each step before the signing can still be done in time
  // (days from the signing). When there is less time than a step would
  // ideally have, it is due by this day instead.
  const LATEST = { kind: -8, officiant: -8, leave: -8, papers: -9, waiver: -9, apply: APPLY_BY, appear: APPLY_BY, witnesses: -3, license: -1 };

  // Each step: its phase, words, when it is due (days from the signing
  // date), and whether it is only for one kind of license (`only`) or only
  // when a name changes (`name`). `links` are the pages that do the step or
  // explain it, each a button on the step's page, the one that does it first.
  const STEPS = [
    {
      id: "where", phase: "Decide", title: "Pick the signing day and place", due: -75,
      text: "With a self-uniting license you marry yourselves, with no officiant, anywhere in Pennsylvania: at home is fine, with no courthouse and no ceremony. The license works anywhere in the state and only in the state. This is your legal marriage date, the one the Army and every form will use; the wedding later changes nothing legally.",
      facts: [["Where", "Anywhere in Pennsylvania"], ["Officiant", "None needed"]],
      links: [["The county's license page", COUNTY_PAGE]],
    },
    {
      id: "kind", phase: "Decide", title: "Settle on a self-uniting license", due: -70,
      text: "Self-uniting: the two of you sign with two witnesses, and nobody officiates. Traditional: a judge or clergy member marries you and signs. The fee is the same, and you choose when you apply. This list is set for self-uniting; switch it in the widget's settings if that changes.",
      links: [["The county's license page", COUNTY_PAGE]],
    },
    {
      id: "officiant", phase: "Decide", title: "Book a judge", due: -60, only: "traditional",
      text: "Magisterial district judges and Common Pleas judges in Pennsylvania can marry you. Call the judge's office to ask which days they do weddings and whether there is a fee, and book a time on your date.",
    },
    {
      id: "witnesses", phase: "Decide", title: "Ask two witnesses", due: -45, only: "self",
      text: "A self-uniting license is signed by the two of you and two adult witnesses. Anyone over 18 will do, family or friends, and they only need to be there for the signing.",
    },
    {
      id: "leave", phase: "Decide", title: "Line up the time", due: -60,
      text: "Applying can be done online and by video, so you may need no time off at all; check the video appointment fits your duty schedule. If orders or leave make the timing tight, raise it now: it decides whether you need the waiver below.",
      links: [["Request leave in IPPS-A", IPPSA]],
    },
    {
      id: "papers", phase: "Get ready", title: "Gather what you need", due: -62,
      text: "Each of you needs a valid photo ID, such as a driver's license, passport or military ID, and your Social Security number. The application also asks for each parent's full name and where they were born. If either of you was married before, have the date and county it ended and the divorce decree or death certificate.",
      facts: [["Photo ID", "One each"], ["Earlier marriage", "Decree, plus 10 dollars"]],
      links: [["What the county asks for", COUNTY_PAGE]],
    },
    {
      id: "waiver", phase: "Get ready", title: "Ask about skipping the three-day wait", due: -30,
      text: "Only if you need it. A judge can waive the three-day wait, and active-duty service is a common reason; several Pennsylvania counties charge nothing for a waiver with a military ID. Ask Allegheny's marriage license office how they handle it before you apply.",
      facts: [["Phone", "412-350-4230"], ["Email", "dcrml@alleghenycounty.us"]],
      links: [["Orphans' Court, which grants waivers", ORPHANS_COURT], ["The county's license page", COUNTY_PAGE]],
    },
    {
      id: "apply", phase: "Apply", title: "Fill in the application", due: APPLY_FROM, window: true, records: "applied",
      text: "Apply online with Allegheny County's Department of Court Records, which needs an email address and sends a confirmation, or in person. Apply no more than about 58 days before the signing date, so the license is still good on the day. Two or three weeks ahead is comfortable; about eight days ahead is the latest to have it mailed, and four days ahead the very last, collecting it in person. An application is not yet a license.",
      links: [["Apply online", PORTAL], ["How applying works", COUNTY_PAGE]],
    },
    {
      id: "appear", phase: "Apply", title: "Appear together and pay", due: APPLY_FROM, window: true,
      text: "Both of you appear, in person or by video, which helps if you are away. Bring your photo IDs. The office is on the first floor of the City-County Building, 414 Grant Street, Pittsburgh; phone 412-350-4230. Weekdays 8:30 to 4:30, with no applications after 4. October to March it stays open to 7 on Wednesdays; April to September it opens Saturdays, 9 to 4. The fee is 90 dollars, cash or card, plus 10 for each divorce decree.",
      facts: [["Fee", "90 dollars"], ["Pay by", "Cash or card"], ["Phone", "412-350-4230"]],
      links: [["Your application on the county portal", PORTAL], ["Hours and the video appointment", COUNTY_PAGE]],
    },
    {
      id: "wait", phase: "Apply", title: "Wait the three days", due: APPLY_FROM + WAIT_DAYS, after: "applied",
      text: "By law the license cannot be issued before the third day after you apply, unless a judge has waived the wait.",
    },
    {
      id: "license", phase: "Apply", title: "Receive the license and check it", due: -14, records: "issued",
      text: "It is mailed to you, or you can collect it at the office. Check every name, date and spelling now. It is valid for 60 days from the day it is issued, so the signing date must fall inside that.",
      links: [["Check on it in the county portal", PORTAL]],
    },
    {
      id: "ceremony", phase: "Signing day", title: "Get your witnesses together", due: 0,
      text: "The two of you and your two witnesses, together in Pennsylvania, inside the license's 60 days. No words or ceremony are required by law.",
    },
    {
      id: "sign", phase: "Signing day", title: "Sign the license", due: 0,
      text: "Self-uniting: the two of you and your two witnesses sign the marriage return, and that makes you married. Traditional: the judge fills it in and signs. Use dark ink and fill in the boxes exactly as the form says; take a photo of it before it goes.",
      links: [["How to fill in the return", RETURN_PAGE]],
    },
    {
      id: "return", phase: "Signing day", title: "Send the return back", due: 10,
      text: "Mail or bring the signed return to the Department of Court Records within 10 days; with a self-uniting license this is your job. Sending it tracked is worth it. If it never arrives, there is no record that you are married, and the Army will need that record.",
      facts: [["Within", "10 days"], ["Send to", "414 Grant St, Pittsburgh"]],
      links: [["Returning it", RETURN_PAGE], ["The county portal", PORTAL]],
    },
    {
      id: "recorded", phase: "Afterward", title: "Check it was recorded", due: 17,
      text: "Call or email the Department of Court Records and ask whether the return has been filed and recorded.",
      facts: [["Phone", "412-350-4230"]],
      links: [["Look it up in the county portal", PORTAL]],
    },
    {
      id: "copies", phase: "Afterward", title: "Order certified copies", due: 20,
      text: "Order triple-seal certified copies online or at the office, with one spouse's name as it was on the application and the year. The Army and every office below will ask for one, so get several.",
      links: [["Order copies in the county portal", PORTAL], ["About marriage records", RECORDS_PAGE]],
    },
    {
      id: "celebration", phase: "Afterward", title: "Tell the wedding officiant", due: 60,
      text: "Your wedding later is a celebration, not a legal marriage: you are already married. Tell whoever officiates so they do not file anything, and use your legal date, not the wedding's, on every form.",
    },
    {
      id: "deers", phase: "Army", title: "Enroll your spouse in DEERS", due: 25,
      text: "Go to a RAPIDS ID card office together, or with your spouse carrying your signed DD Form 1172-2, and bring the certified marriage record and your spouse's photo ID and Social Security card. Your spouse is enrolled and gets a dependent ID card. Book a time ahead on the ID card office's appointment site.",
      facts: [["Bring", "Certified copy, both IDs"]],
      links: [["Book an ID card appointment", ID_CARD_OFFICE], ["DD Form 1172-2", DD1172]],
    },
    {
      id: "tricare", phase: "Army", title: "Sign your spouse up for TRICARE", due: 30,
      text: "Marriage opens a TRICARE enrollment for 90 days from your legal marriage date, and it starts from DEERS. Once your spouse shows in DEERS, choose their plan on milConnect or the TRICARE site.",
      facts: [["Window", "90 days"]],
      links: [["Enroll on milConnect", MILCONNECT], ["TRICARE: getting married", "https://www.tricare.mil/LifeEvents/Marriage"]],
    },
    {
      id: "bah", phase: "Army", title: "Start BAH at the with-dependents rate", due: 30,
      text: "Take the certified marriage record and your DEERS confirmation to your S1 or finance office, which starts the with-dependents housing allowance from the date of the marriage. It can take a month or two to show on your pay, and is paid back to your legal marriage date when it does. Check your LES.",
      links: [["Your LES on myPay", "https://mypay.dfas.mil/"], ["BAH rates", "https://www.travel.dod.mil/Allowances/Basic-Allowance-for-Housing/"]],
    },
    {
      id: "ippsa", phase: "Army", title: "Update your records in IPPS-A", due: 30,
      text: "Change your marital status, add your spouse, and update your DD Form 93, the Record of Emergency Data, so the Army knows whom to notify. Your S1 can help if something will not change.",
      links: [["Open IPPS-A", IPPSA]],
    },
    {
      id: "sgli", phase: "Army", title: "Update SGLI and FSGLI", due: 35,
      text: "In SOES on milConnect, review your SGLI beneficiaries: marriage does not change them for you. Your spouse is covered by Family SGLI automatically once in DEERS, with a monthly premium; keep it, change the amount or decline it there.",
      links: [["SOES on milConnect", MILCONNECT], ["About Family SGLI", "https://www.va.gov/life-insurance/options-eligibility/fsgli/"]],
    },
    {
      id: "tsp", phase: "Army", title: "TSP and other beneficiaries", due: 45,
      text: "Update your Thrift Savings Plan beneficiary on the TSP site, then any other life insurance and accounts. Look at your W-4 withholding too, and remember you may file taxes jointly for the year you married.",
      links: [["TSP", "https://www.tsp.gov/"], ["IRS withholding estimator", "https://www.irs.gov/individuals/tax-withholding-estimator"]],
    },
    {
      id: "ssa", phase: "Changing a name", title: "Social Security card", due: 35, name: true,
      text: "First, because the others check against it, DEERS included. Fill in form SS-5 and show a certified copy and your ID, online, by mail or at an office. It costs nothing.",
      links: [["Change your name with Social Security", "https://www.ssa.gov/personal-record/change-name"]],
    },
    {
      id: "penndot", phase: "Changing a name", title: "Driver's license", due: 45, name: true,
      text: "Wait until Social Security shows the new name, a few days, then go to a PennDOT driver license center with your current license and a certified copy of the marriage record.",
      links: [["PennDOT: changing your name", "https://www.pa.gov/services/dmv/change-a-driver-license-name-or-address"]],
    },
    {
      id: "passport", phase: "Changing a name", title: "Passport", due: 55, name: true,
      text: "If your passport was issued less than a year ago, use form DS-5504, which costs nothing. Otherwise renew by mail with form DS-82. Either way send a certified copy of the marriage record.",
      links: [["Changing the name on a passport", "https://travel.state.gov/content/travel/en/passports/have-passport/change-update.html"]],
    },
    {
      id: "rest", phase: "Changing a name", title: "Everyone else", due: 60, name: true,
      text: "DEERS and the military ID card, your employer and payroll, banks and cards, voter registration, insurance, doctors, the lease or mortgage, utilities and loyalty programs.",
    },
  ];

  // How each step is done: online, in person somewhere, either, or nowhere in
  // particular. The second word picks the colour of the tag.
  const HOW = {
    where: ["Anywhere", "none"],
    kind: ["Anywhere", "none"],
    officiant: ["By phone", "online"],
    witnesses: ["Anywhere", "none"],
    leave: ["Anywhere", "none"],
    papers: ["At home", "none"],
    waiver: ["Phone or email", "online"],
    apply: ["Online", "online"],
    appear: ["Video or in person", "either"],
    wait: ["Nothing to do", "none"],
    license: ["Mailed to you", "online"],
    ceremony: ["In person, together", "person"],
    sign: ["In person, together", "person"],
    return: ["By mail", "online"],
    recorded: ["Phone or email", "online"],
    copies: ["Online", "online"],
    celebration: ["Anywhere", "none"],
    deers: ["In person: ID card office", "person"],
    tricare: ["Online", "online"],
    bah: ["In person: S1 or finance", "person"],
    ippsa: ["Online", "online"],
    sgli: ["Online", "online"],
    tsp: ["Online", "online"],
    ssa: ["Online, mail or in person", "either"],
    penndot: ["In person: PennDOT", "person"],
    passport: ["By mail", "online"],
    rest: ["Mostly online", "online"],
  };
  const howOf = (step) => HOW[step.id] ?? ["Anywhere", "none"];

  const kindLabel = { traditional: "Traditional, with a judge", self: "Self-uniting, no officiant" };
  const longDate = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric" });
  const shortDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

  // "2027-05-22" as midnight that day, here; or null.
  function dayOf(text) {
    const match = String(text ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(day.getTime()) ? null : day;
  }
  const isoDay = (day) => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  const today = () => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  };
  const plus = (day, days) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
  const daysFrom = (from, to) => Math.round((to - from) / DAY);
  function away(day) {
    const days = daysFrom(today(), day);
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    if (days === -1) return "Yesterday";
    return days > 0 ? `in ${days} days` : `${-days} days ago`;
  }

  // The steps that apply, given the kind of license and whether a name changes.
  function stepsFor(settings) {
    const kind = settings.kind === "traditional" ? "traditional" : "self";
    return STEPS.filter((step) => (!step.only || step.only === kind) && (!step.name || settings.names !== false))
      .sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || (dueOf(a, settings) ?? 0) - (dueOf(b, settings) ?? 0) || a.due - b.due);
  }
  // The phases in the order they come, each step in its phase by when it is due.
  const PHASES = [...new Set(STEPS.map((step) => step.phase))];

  // When a step is due: from the day things really happened where they have,
  // otherwise from the signing date. A step whose ideal day has already gone
  // is due by the last day it can still be done in time.
  // A day the person has planned for a step comes before all of that.
  function dueOf(step, settings) {
    const planned = dayOf(settings.plan?.[step.id]);
    if (planned) return planned;
    const date = dayOf(settings.ceremony);
    const applied = dayOf(settings.done?.apply);
    if (step.after === "applied") return applied ? plus(applied, WAIT_DAYS) : date ? plus(dueOf(STEPS.find((one) => one.id === "apply"), settings), WAIT_DAYS) : null;
    if (!date) return null;
    const ideal = plus(date, step.due);
    if (!(step.id in LATEST) || ideal >= today()) return ideal;
    return plus(date, LATEST[step.id]);
  }
  // Whether a step's ideal day has gone, so it is now on a "do by" footing.
  const squeezed = (step, settings) => !settings.plan?.[step.id] && step.id in LATEST && dayOf(settings.ceremony) && plus(dayOf(settings.ceremony), step.due) < today();

  // The figures that follow from the signing date and what is done.
  function keyDates(settings) {
    const date = dayOf(settings.ceremony);
    const applied = dayOf(settings.done?.apply);
    const issued = dayOf(settings.done?.license) ?? (applied ? plus(applied, WAIT_DAYS) : null);
    return {
      date,
      applyFrom: date ? plus(date, APPLY_FROM) : null,
      // A planned day to appear and pay is the day to have applied by.
      applyBy: dayOf(settings.plan?.appear) ?? (date ? plus(date, APPLY_BY) : null),
      lastApply: date ? plus(date, LAST_APPLY) : null,
      applied,
      issued,
      expires: issued ? plus(issued, VALID_DAYS) : null,
      returnBy: date ? plus(date, 10) : null,
      tricareBy: date ? plus(date, 90) : null,
      deadline: dayOf(settings.deadline),
    };
  }

  // The steps widget's settings, read from the layout (and its companion).
  async function stepsSettings() {
    const layout = await fetch(boardUrl, { cache: "no-store" }).then((reply) => reply.json());
    const settings = layout.widgets?.find((widget) => widget.type === "marriage-steps")?.settings ?? {};
    return { done: {}, kind: "self", names: true, ...settings };
  }

  // A page for one step: what to do, when, and buttons to act.
  function stepPage(step, settings, update, ask, open) {
    return (content, close) => {
      const due = dueOf(step, settings);
      const doneOn = dayOf(settings.done?.[step.id]);
      const dates = keyDates(settings);
      const planned = Boolean(dayOf(settings.plan?.[step.id]));
      const open = !planned && step.window && dates.applyFrom && dates.applyFrom > today();
      const when = open
        ? `${shortDay.format(dates.applyFrom)} to ${shortDay.format(dates.applyBy)}`
        : due ? longDate.format(due) : "Set the signing date";
      content.append(
        facts([
          ["Status", doneOn ? `Done ${shortDay.format(doneOn)}` : due && due < today() ? "Overdue" : "Still to do"],
          [open ? "Window" : planned ? "Planned for" : squeezed(step, settings) ? "Do by" : "Aim for", when],
          ["Which is", !doneOn && due ? away(due) : undefined],
          ["How", howOf(step)[0]],
          ["Stage", step.phase],
          ...(step.facts ?? []),
        ]),
        element("p", "marriage-text", step.text)
      );
      if (step.id === "license" && dates.expires) content.append(element("p", "marriage-text marriage-warn", `Your license is good until ${longDate.format(dates.expires)}.`));
      const buttons = element("div", "button-row");
      // Only the steps widget, which keeps what is done, can tick a step.
      if (update) {
        buttons.append(
          actionButton(doneOn ? "Not done after all" : "Mark it done today", () => {
            update(step.id, !doneOn);
            close();
          }, doneOn ? "button" : "button primary")
        );
      }
      if (!doneOn && due) buttons.append(actionButton("Put it on my calendar", () => ask(`Add an all-day event to my calendar on ${longDate.format(due)} called "Marriage: ${step.title}".`)));
      // The page that does the step stands out while the step is still to do.
      (step.links ?? []).forEach(([label, url], index) => {
        buttons.append(actionButton(label, () => open(url), !doneOn && index === 0 && !update ? "button primary" : "button"));
      });
      content.append(buttons);
    };
  }

  registerWidget("marriage-steps", {
    accent: "var(--pink)",
    name: "Legal marriage steps",
    description: "Every step to marry legally in Pennsylvania as a soldier, each due by the signing date. Tap a step to tick it.",
    title: "Legal marriage",
    size: [7, 8],
    settings: [
      { key: "ceremony", personal: true, label: "Signing date (year-month-day)", type: "text", default: "" },
      { key: "kind", personal: true, label: "Kind of license", type: "select", options: [["traditional", "Traditional, with a judge"], ["self", "Self-uniting"]], default: "self" },
      { key: "names", personal: true, label: "Include changing a name", type: "toggle", default: true },
      { key: "deadline", personal: true, label: "Everything done before (year-month-day)", type: "text", default: "" },
      { key: "done", label: "Done", type: "hidden", default: {} },
      // Days planned for particular steps, by step, in place of the reckoning.
      { key: "plan", personal: true, label: "Planned days", type: "hidden", default: {} },
    ],
    styles: `
      .marriage { display: flex; flex-direction: column; height: 100%; gap: 0.4rem; }
      .marriage-top { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
      .marriage-top label { color: var(--muted); font-size: max(0.8rem, min(5cqh, 3cqw)); }
      .marriage-top label { display: flex; align-items: center; gap: 0.5rem; }
      .marriage-pick { position: relative; display: inline-block; }
      .marriage-pick .text-input { width: auto; margin: 0; -webkit-appearance: none; appearance: none; padding-right: 3rem; text-align: left; }
      .marriage-pick input::-webkit-calendar-picker-indicator { position: absolute; inset: 0; width: auto; height: auto; margin: 0; padding: 0; opacity: 0; cursor: pointer; }
      .marriage-pick > .icon { position: absolute; right: 1rem; top: 50%; width: 1.2rem; height: 1.2rem; transform: translateY(-50%); color: var(--muted); pointer-events: none; }
      .marriage-bar { flex: none; height: 0.4rem; border-radius: 0.2rem; background: var(--surface); overflow: hidden; }
      .marriage-bar > div { height: 100%; background: var(--accent); transition: transform 0.6s ease; transform-origin: left; }
      .marriage-rows { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .marriage-phase { margin: 0.7rem 0 0.15rem; color: var(--accent); font-size: 0.78rem; letter-spacing: 0.08em; text-transform: uppercase; }
      .marriage-rows .done .marriage-title { color: var(--muted); text-decoration: line-through; }
      .marriage-main { display: flex; align-items: baseline; gap: 0.6rem; min-width: 0; }
      .marriage-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .marriage-how { flex: none; padding: 0.05rem 0.5rem; border: 1px solid currentColor; border-radius: 1rem; font-size: 0.75rem; white-space: nowrap; }
      .marriage-how-online { color: var(--green); }
      .marriage-how-person { color: var(--peach); }
      .marriage-how-either { color: var(--blue); }
      .marriage-how-none { color: var(--muted); }
      .marriage-rows .done .marriage-how { opacity: 0.5; }
      .marriage-rows .figure { color: var(--muted); }
      .marriage-rows .done .figure { color: var(--green); }
      .marriage-rows .late .aside { color: var(--peach); }
      .marriage-rows .soon .aside { color: var(--accent); }
      .marriage-text { line-height: 1.5; max-width: 46rem; }
      .marriage-warn { color: var(--peach); }
    `,
    render({ body, settings, save, maximized, detail, ask, open }) {
      const done = { ...(settings.done ?? {}) };
      const update = (id, isDone) => {
        if (isDone) done[id] = isoDay(today());
        else delete done[id];
        settings.done = { ...done };
        save({ done: settings.done });
        draw();
      };

      const wrap = element("div", "marriage");
      const top = element("div", "marriage-top");
      const label = element("label", "", "Signing date");
      const field = element("input", "text-input");
      field.type = "date";
      field.value = dayOf(settings.ceremony) ? settings.ceremony.slice(0, 10) : "";
      field.addEventListener("change", () => {
        settings.ceremony = field.value;
        save({ ceremony: field.value });
        draw();
      });
      // The date box keeps its own picker, with the chevron the calendar
      // dashboard uses in place of the browser's arrow.
      const pick = element("span", "marriage-pick");
      pick.append(field, icon("chevron-down"));
      label.append(" ", pick);
      const summary = element("span", "muted");
      top.append(label, summary);
      const bar = element("div", "marriage-bar");
      const fill = element("div");
      bar.append(fill);
      const rows = element("div", "marriage-rows");
      wrap.append(top, bar, rows);
      body.append(wrap);

      function draw() {
        const steps = stepsFor(settings);
        const count = steps.filter((step) => done[step.id]).length;
        fill.style.transform = `scaleX(${steps.length ? count / steps.length : 0})`;
        summary.textContent = `${count} of ${steps.length} done${maximized ? ` · ${kindLabel[settings.kind] ?? kindLabel.self}` : ""}`;
        const now = today();
        const parts = [];
        let phase = null;
        for (const step of steps) {
          if (step.phase !== phase) {
            phase = step.phase;
            parts.push(element("div", "marriage-phase", phase));
          }
          const due = dueOf(step, settings);
          const isDone = Boolean(done[step.id]);
          // The step's name, and beside it how it is done.
          const [how, where] = howOf(step);
          const main = element("span", "marriage-main");
          main.append(element("span", "marriage-title", step.title), element("span", `marriage-how marriage-how-${where}`, how));
          const row = listRow({
            figure: icon(isDone ? "circle-check" : "circle"),
            main,
            aside: isDone ? "Done" : due ? `${squeezed(step, settings) && due >= now ? "by " : ""}${shortDay.format(due)}${maximized ? `, ${away(due)}` : ""}` : "",
            onTap: () => (maximized ? detail(step.title, stepPage(step, settings, update, ask, open)) : update(step.id, !isDone)),
          });
          if (isDone) row.classList.add("done");
          else if (due && due < now) row.classList.add("late");
          else if (due && daysFrom(now, due) <= 14) row.classList.add("soon");
          // On the tile a tap ticks the step; filling the screen it opens it.
          if (!maximized) row.dataset.direct = "";
          parts.push(row);
        }
        rows.replaceChildren(...parts);
      }
      draw();
    },
  });

  // The signing date, and the one thing to do next.
  registerWidget("marriage-next", {
    accent: "var(--pink)",
    name: "Legal marriage: next step",
    description: "Days to the signing and the next step that is due. Reads the steps widget.",
    title: "Next step",
    size: [5, 4],
    styles: `
      .mnext { display: flex; flex-direction: column; justify-content: space-between; height: 100%; gap: 0.4rem; }
      .mnext-head { display: flex; align-items: baseline; gap: 0.6rem; flex-wrap: wrap; }
      .mnext-days { font-size: min(26cqh, 16cqw); font-weight: 250; line-height: 1; }
      .mnext-unit { color: var(--muted); font-size: max(0.85rem, min(8cqh, 4.5cqw)); }
      .mnext-late { color: var(--peach); font-size: max(0.8rem, min(7cqh, 4cqw)); }
      .mnext-step { font-size: max(1rem, min(11cqh, 6cqw)); color: var(--accent); line-height: 1.2; }
      .mnext-when { color: var(--muted); font-size: max(0.8rem, min(7cqh, 4cqw)); }
      .mnext-when.late { color: var(--peach); }
      .mnext-then { color: var(--muted); font-size: max(0.8rem, min(7cqh, 4cqw)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .maximized .mnext { justify-content: flex-start; gap: 1.2rem; }
      .maximized .mnext-days { font-size: min(16cqh, 10cqw); }
    `,
    render({ body, refresh, maximized, number, detail, ask, open, go, here }) {
      refresh(60, async () => {
        const settings = await stepsSettings();
        const dates = keyDates(settings);
        const now = today();
        // What is left, most urgent first: by the day it is due, then in the
        // order of the list.
        const left = stepsFor(settings)
          .filter((step) => !settings.done[step.id])
          .map((step, order) => ({ step, order, due: dueOf(step, settings) }))
          .sort((a, b) => (a.due ?? 0) - (b.due ?? 0) || a.order - b.order);
        const late = left.filter((entry) => entry.due && entry.due < now);
        const next = left[0];
        // When a step is due, in words: overdue, due by a day, or due on one.
        const whenOf = ({ step, due }) => {
          if (!due) return step.phase;
          if (due < now) return `Overdue: was due ${shortDay.format(due)}`;
          return `${squeezed(step, settings) ? "Do by" : "Due"} ${shortDay.format(due)}, ${away(due).toLowerCase()}`;
        };
        const wrap = element("div", "mnext");
        const head = element("div");
        if (dates.date) {
          const days = daysFrom(now, dates.date);
          const line = element("div", "mnext-head");
          const big = element("span", "mnext-days");
          big.append(number("days", Math.abs(days)));
          line.append(big, element("span", "mnext-unit", days >= 0 ? `${days === 1 ? "day" : "days"} to signing, ${shortDay.format(dates.date)}` : `${days === -1 ? "day" : "days"} married`));
          head.append(line);
          if (late.length) head.append(element("div", "mnext-late", `${late.length} ${late.length === 1 ? "step is" : "steps are"} overdue`));
        } else {
          head.append(element("div", "mnext-step", "Set the signing date"), element("div", "mnext-when", "On the steps list, at the top."));
        }
        wrap.append(head);
        const foot = element("div");
        if (next) {
          foot.append(element("div", "mnext-unit", "Next"), element("div", "mnext-step", next.step.title), element("div", next.due && next.due < now ? "mnext-when late" : "mnext-when", whenOf(next)));
          if (!maximized && left[1]) foot.append(element("div", "mnext-then", `Then: ${left[1].step.title}, ${left[1].due ? shortDay.format(left[1].due) : ""}`));
        } else {
          foot.append(element("div", "mnext-step", "Every step is done"));
        }
        wrap.append(foot);
        if (maximized && next) {
          const later = left.slice(1, 7);
          if (later.length) {
            wrap.append(element("div", "mnext-unit", "After that"));
            for (const entry of later) {
              const row = listRow({ main: entry.step.title, aside: whenOf(entry), onTap: () => detail(entry.step.title, stepPage(entry.step, settings, null, ask, open)) });
              wrap.append(row);
            }
          }
          const buttons = element("div", "button-row");
          buttons.append(
            actionButton(`Open: ${next.step.title}`, () => detail(next.step.title, stepPage(next.step, settings, null, ask, open)), "button primary"),
            // Straight to the page that does the next step, where there is one.
            ...(next.step.links?.length ? [actionButton(next.step.links[0][0], () => open(next.step.links[0][1]))] : []),
            actionButton("The whole checklist", () => go(null, { widget: here("marriage-steps") }))
          );
          wrap.append(buttons);
        }
        body.replaceChildren(wrap);
      });
    },
  });

  // The dates the law and the Army set, from the signing date and what is done.
  registerWidget("marriage-dates", {
    accent: "var(--pink)",
    name: "Legal marriage: key dates",
    description: "When you can apply, the last good day, when the license runs out, when the return is due and the TRICARE window.",
    title: "Key dates",
    size: [5, 4],
    styles: `
      .mdates { display: flex; flex-direction: column; gap: 0.3rem; }
      .mdates-say { font-size: max(0.95rem, min(8cqh, 4.5cqw)); color: var(--accent); line-height: 1.25; }
      .mdates-say.late { color: var(--peach); }
      .mdates .list-row .aside { color: var(--muted); }
      .mdates .list-row.late .aside { color: var(--peach); }
      .mdates .list-row.past { opacity: 0.55; }
    `,
    render({ body, refresh, maximized, detail }) {
      refresh(60, async () => {
        const settings = await stepsSettings();
        const d = keyDates(settings);
        if (!d.date) {
          body.replaceChildren(message("Set the signing date on the steps list"));
          return;
        }
        const now = today();
        const applied = Boolean(settings.done.apply);
        // The one thing the dates say right now, in a line.
        let say = "";
        let urgent = false;
        if (!applied) {
          if (d.applyFrom > now) say = `You can apply from ${shortDay.format(d.applyFrom)}`;
          else if (d.applyBy >= now) say = d.applyBy > now ? `Apply within ${daysFrom(now, d.applyBy)} ${daysFrom(now, d.applyBy) === 1 ? "day" : "days"}` : "Apply today";
          else if (d.lastApply >= now) {
            say = `Apply by ${shortDay.format(d.lastApply)} and collect the license in person`;
            urgent = true;
          } else {
            say = `Too late to apply for ${shortDay.format(d.date)} without a waiver: move the date`;
            urgent = true;
          }
        } else if (d.date >= now) say = `License ready ${shortDay.format(d.issued)}; signing ${away(d.date).toLowerCase()}`;
        else if (!settings.done.return) {
          say = `Send the return by ${shortDay.format(d.returnBy)}`;
          urgent = d.returnBy < now;
        } else say = `TRICARE window open until ${shortDay.format(d.tricareBy)}`;

        // Each date: its name, the day, why it matters, whether it is still to
        // be met, and whether it applies at all now.
        const rows = [
          ["Can apply from", d.applyFrom, "The earliest to apply so the license is still valid on the day: it lasts 60 days from issue, and is issued 3 days after you apply.", !applied, !applied && d.applyFrom > now],
          [settings.plan?.appear ? "Appear and pay" : "Apply by, if mailed", d.applyBy, "Three days' wait for the license, then a few days in the post.", !applied, !applied && d.lastApply >= now],
          ["Last day, if collected", d.lastApply, "Issued three days later, the day before the signing, if you collect it in person at the City-County Building.", !applied, !applied],
          ["Applied", d.applied, "The day you ticked off the application.", false, applied],
          ["License ready", d.issued, "Three days after applying, unless the wait was waived.", false, applied],
          ["Signing", d.date, "Your legal marriage date: in Pennsylvania, inside the license's 60 days.", false, true],
          ["Return due", d.returnBy, "The signed return must reach the issuing office within 10 days.", !settings.done.return, true],
          ["TRICARE by", d.tricareBy, "Marriage opens 90 days to add your spouse to TRICARE, starting from DEERS.", !settings.done.tricare, true],
          ["Leave for work", d.deadline, "Every step is planned to be done before this day.", false, true],
        ].filter(([, day, , , shown]) => day && shown)
          .sort((a, b) => a[1] - b[1]);
        const warnings = [];
        if (d.deadline) {
          const after = stepsFor(settings).filter((step) => !settings.done[step.id] && dueOf(step, settings) >= d.deadline);
          if (after.length) warnings.push(`${after.length} ${after.length === 1 ? "step falls" : "steps fall"} on or after ${shortDay.format(d.deadline)}: ${after.map((step) => step.title).join(", ")}.`);
        }
        if (d.expires && d.expires < d.date) warnings.push("The license runs out before the signing date: you would need to apply again.");
        if (d.applied && d.applied < d.applyFrom) warnings.push("That application is too early for this signing date.");
        const list = element("div", "mdates");
        list.append(element("div", urgent ? "mdates-say late" : "mdates-say", say));
        for (const [name, day, why, open] of rows) {
          const row = listRow({
            main: name,
            aside: maximized ? `${longDate.format(day)}, ${away(day).toLowerCase()}` : shortDay.format(day),
            onTap: () => detail(name, (content) => content.append(facts([["Date", longDate.format(day)], ["Which is", away(day)]]), element("p", "marriage-text", why))),
          });
          if (open && day < now) row.classList.add("late");
          else if (day < now) row.classList.add("past");
          list.append(row);
        }
        for (const text of warnings) list.append(element("p", "marriage-text marriage-warn", text));
        body.replaceChildren(list);
      });
    },
  });
}
