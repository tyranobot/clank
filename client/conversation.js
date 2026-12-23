"use strict";
// What the conversation panel needs to know of words: how a written reply is
// laid out, which answers a question invites, and what might be asked of
// Clank to begin with. The panel itself is in client.js.
//
// A reply comes from a model that may have read strangers' email and web
// pages, so nothing here is ever handed to the page as markup: every piece is
// made as an element with its text set, and a link goes only to the web and
// shows where it leads.

// The pieces of one line: plain words, **bold**, [a name](its address) and
// bare addresses.
const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
// The start of a piece whose end has not come yet, kept back while a reply is
// still being written so that its markup is not seen.
const OPEN_PIECE = /(?:\*\*?[^*\n]*|\[[^\]\n]*(?:\](?:\([^)\n]*)?)?)$/;

function linkTo(address, name) {
  let where;
  try {
    where = new URL(address);
  } catch {
    return document.createTextNode(name || address);
  }
  const host = where.hostname.replace(/^www\./, "");
  const link = document.createElement("a");
  link.href = where.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = name || host;
  // Where it goes, unless its name already says: a name can claim anything.
  if (name && !name.toLowerCase().includes(host.toLowerCase())) {
    const at = document.createElement("small");
    at.textContent = ` ${host}`;
    link.append(at);
  }
  return link;
}

// Put one line's words into `node`. Characters from number `fresh` on have
// only just arrived, and fade in.
function writeLine(node, text, fresh = Infinity) {
  let at = 0;
  const plain = (words, start) => {
    const old = Math.max(0, Math.min(words.length, fresh - start));
    if (old) node.append(words.slice(0, old));
    if (old === words.length) return;
    const piece = document.createElement("span");
    piece.textContent = words.slice(old);
    node.append(piece);
  };
  for (const found of text.matchAll(INLINE)) {
    if (found.index > at) plain(text.slice(at, found.index), at);
    if (found[1]) {
      const strong = document.createElement("strong");
      strong.textContent = found[1];
      node.append(strong);
    } else {
      node.append(linkTo(found[3] ?? found[4], found[2]));
    }
    at = found.index + found[0].length;
  }
  if (at < text.length) plain(text.slice(at), at);
}

// Lay a reply out in `node`: paragraphs, and lists where lines begin with a
// dash or a number. With `writing`, more of it is still to come, and what has
// come since the last call (`node.dataset.shown` characters) fades in.
function writeReply(node, text, writing = false) {
  const shown = writing ? Number(node.dataset.shown ?? 0) : Infinity;
  let said = text.replace(/^\s+/, "");
  if (writing) said = said.replace(OPEN_PIECE, "");
  node.dataset.shown = String(said.length);
  node.replaceChildren();
  let list = null;
  let start = 0;
  for (const raw of said.split("\n")) {
    const begins = start;
    start += raw.length + 1;
    const line = raw.trimEnd();
    if (!line.trim()) {
      list = null;
      continue;
    }
    const item = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+/);
    const heading = item ? null : line.match(/^\s*#{1,6}\s+/);
    const lead = (item ?? heading ?? line.match(/^\s*/))[0].length;
    let holder;
    if (item) {
      const kind = item[1] ? "OL" : "UL";
      if (list?.tagName !== kind) {
        list = document.createElement(kind);
        if (item[1]) list.start = Number(item[1]);
        node.append(list);
      }
      holder = document.createElement("li");
      list.append(holder);
    } else {
      list = null;
      holder = document.createElement("p");
      if (heading) holder.className = "lead";
      node.append(holder);
    }
    writeLine(holder, line.slice(lead), shown - begins - lead);
  }
}

// A reply with its markup taken off, for where it is shown as bare words.
function plainReply(text) {
  return text.replace(INLINE, (whole, bold, name, _address, bare) => bold ?? name ?? bare).trim();
}

// ---- Answers to a question, as buttons ----

const LAST_SENTENCE = /[^.!?\n]*\?["')\]]*\s*$/;
const YES_OR_NO =
  /^(?:(?:so|and|but|then|okay|ok|also|or|if so|for now|just to be sure|before i do)[, ]+)?(?:shall|should|do|does|did|is|are|was|were|am|can|could|will|would|have|has|want|ready|ok(?:ay)?|sound)\b/i;

// The few answers a reply's closing question plainly invites: the things it
// offers ("Team 1, Team 2 or Team 3?"), or yes and no. None when it is a
// question that wants words of its own.
function answersTo(reply) {
  const question = reply.trim().match(LAST_SENTENCE)?.[0].trim();
  if (!question) return [];
  const named = question.match(/:\s*([^:]+)\?$/)?.[1] ?? (!YES_OR_NO.test(question) && /^(?:the |a |an )?[\w' -]{1,30}(?:, [\w' -]{1,30})* or [\w' -]{1,30}\?$/i.test(question) ? question.slice(0, -1) : "");
  if (/\bor\b/i.test(named)) {
    const offered = named.split(/,\s*(?:or\s+)?|\s+or\s+/i).map((one) => one.trim()).filter(Boolean);
    if (offered.length >= 2 && offered.length <= 5 && offered.every((one) => one.length <= 40)) {
      return offered.map((one) => one[0].toUpperCase() + one.slice(1));
    }
  }
  // "Should I add it to Friday or Saturday?" is no question for a yes.
  if (YES_OR_NO.test(question) && !/\bor\b(?! not\b)/i.test(question)) return ["Yes", "No"];
  return [];
}

// ---- What might be asked ----
//
// Shown where nothing has been said yet, since a box to type in says nothing
// of what he can do. `send` is asked at once; `begin` is put in the box to be
// finished.
function suggestions(title) {
  const some = [
    { send: "What's my day like?" },
    { begin: "Make me a dashboard about " },
    { send: "What can you do?" },
  ];
  if (title) some.splice(1, 0, { send: `What's worth knowing on the ${title} dashboard right now?`, label: `What's new on ${title}?` });
  return some;
}

// ---- A card beside a reply ----
//
// What is better seen than heard: a photograph and the opening lines of an
// article, facts, steps to tick off, a few numbers compared
// (desk_display/cards.py). All of it is words, whoever wrote them, and is
// only ever set as text; the picture comes from Wikipedia's own article.

const CARD_PICTURES = /^https:\/\/(?:upload|thumb)\.wikimedia\.org\//;

function piece(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

// The picture and opening lines of an article, put in once they have come.
async function fillFromArticle(card, name, title) {
  let page;
  try {
    const reply = await fetch(`/api/data/article?${new URLSearchParams({ page: name })}`);
    page = (await reply.json()).data?.pages?.[0];
  } catch {
    return;
  }
  if (!page) return;
  if (CARD_PICTURES.test(page.picture ?? "")) {
    const picture = piece("img", "card-picture");
    picture.alt = page.title ?? "";
    picture.referrerPolicy = "no-referrer";
    picture.addEventListener("load", () => {
      // A tall picture stands at the side of the words, a wide one above them.
      card.dataset.shape = picture.naturalWidth > picture.naturalHeight * 1.15 ? "wide" : "tall";
      const frame = piece("div", "card-frame");
      frame.append(picture);
      card.prepend(frame);
      card.dispatchEvent(new CustomEvent("grown", { bubbles: true }));
    });
    // A tap shows it whole, and another puts it back.
    picture.addEventListener("click", (event) => {
      event.stopPropagation();
      card.classList.toggle("open");
      card.dispatchEvent(new CustomEvent("grown", { bubbles: true }));
    });
    picture.src = page.picture;
  }
  const about = title.querySelector(".card-about");
  if (page.about && !about.textContent) about.textContent = page.about;
  if (page.text) {
    const text = piece("p", "card-text", page.text);
    text.addEventListener("click", () => {
      text.classList.toggle("whole");
      card.dispatchEvent(new CustomEvent("grown", { bubbles: true }));
    });
    // Where he compares things or lists facts, those come first.
    const first = card.querySelector(".card-bars");
    if (first) text.dataset.brief = "";
    (first ?? title).after(text);
  }
  if (/^https:\/\/en\.wikipedia\.org\//.test(page.link ?? "")) {
    const source = piece("p", "card-source");
    source.append(linkTo(page.link, "Wikipedia"));
    card.querySelector(".card-words").append(source);
  }
  card.dispatchEvent(new CustomEvent("grown", { bubbles: true }));
}

function cardOf(given) {
  const card = piece("div", "card");
  const inside = piece("div", "card-words");
  const title = piece("div", "card-head");
  title.append(piece("p", "card-title", given.title ?? given.article), piece("p", "card-about", given.about));
  inside.append(title);
  card.append(inside);
  if (given.facts?.length) {
    const facts = piece("dl", "card-facts");
    for (const [name, value] of given.facts) {
      const fact = piece("div", "card-fact");
      fact.append(piece("dt", "", name), piece("dd", "", value));
      facts.append(fact);
    }
    inside.append(facts);
  }
  if (given.bars?.length) {
    const most = Math.max(...given.bars.map(([, value]) => Math.abs(value))) || 1;
    const bars = piece("div", "card-bars");
    const written = new Intl.NumberFormat("en-US", { maximumFractionDigits: most < 10 ? 2 : 1 });
    for (const [name, value] of given.bars) {
      const bar = piece("div", "card-bar");
      const track = piece("span", "card-track");
      const fill = piece("span", "card-fill");
      fill.style.width = `${(100 * Math.abs(value)) / most}%`;
      track.append(fill);
      bar.append(piece("span", "card-bar-name", name), track, piece("span", "card-bar-value", `${written.format(value)}${given.unit ? ` ${given.unit}` : ""}`));
      bars.append(bar);
    }
    inside.append(bars);
  }
  if (given.steps?.length) {
    const steps = piece("ol", "card-steps");
    for (const text of given.steps) {
      const step = piece("li", "card-step");
      const button = piece("button", "", text);
      button.type = "button";
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true")));
      step.append(button);
      steps.append(step);
    }
    inside.append(steps);
  }
  if (given.article) fillFromArticle(card, given.article, title);
  return card;
}
