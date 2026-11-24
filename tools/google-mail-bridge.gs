/**
 * Clank's bridge to Gmail. It can only read.
 *
 * Version 2: adds "read", which returns the text of one conversation so the
 * display can show a whole email when it is tapped. If you deployed the
 * first version, see "Updating" below.
 *
 * This is a Google Apps Script web app. Deployed under your Google account, it
 * gives the display server a private web address that lists recent email
 * matching a Gmail search: who each is from, its subject, and the short
 * preview Gmail shows in the inbox. Asked for one conversation, it returns
 * the text of its messages, without pictures, attachments or links made
 * live. It is given permission to read mail only, so it cannot send, change
 * or delete anything.
 *
 * Setup (about five minutes):
 *   1. Go to https://script.google.com and choose "New project". Make it a
 *      new one, separate from the calendar bridge.
 *   2. Delete what is in the editor and paste in this whole file.
 *   3. In the left bar, click the + beside "Services", choose "Gmail API",
 *      and click Add.
 *   4. Click the gear (Project Settings) and tick "Show appsscript.json
 *      manifest file in editor". Back in the editor, open appsscript.json and
 *      add this line inside the outer braces, so that the permission asked
 *      for is read-only:
 *          "oauthScopes": ["https://www.googleapis.com/auth/gmail.readonly"],
 *   5. Click Deploy > New deployment. For "Select type" choose "Web app".
 *        Execute as:      Me
 *        Who has access:  Anyone
 *   6. Click Deploy and approve the access it asks for. It should say "View
 *      your email messages and settings" and nothing about sending or
 *      deleting. If it asks for more, step 4 was missed.
 *   7. Copy the "Web app" URL it shows (it ends in /exec) and put it in
 *      config.local.toml under [variables]:
 *          mail_bridge_url = "https://script.google.com/macros/s/.../exec"
 *   8. Ask Clank to reload the sources, or restart the display server.
 *
 * Updating a bridge that is already deployed (the address stays the same):
 *   1. Open the project at https://script.google.com, replace everything in
 *      Code.gs with this whole file, and save.
 *   2. Click Deploy > Manage deployments, then the pencil beside the
 *      deployment. Under "Version" choose "New version" and click Deploy.
 *
 * Treat that URL like a password: anyone who has it can read your email. To
 * cut off access, open the project, Deploy > Manage
 * deployments, and archive the deployment.
 */

const MAX_THREADS = 30;
const PREVIEW_LENGTH = 200;
// A conversation is returned as its newest messages, each cut to this length.
const MAX_MESSAGES_READ = 10;
const MAX_TEXT_LENGTH = 20000;

function header(message, name) {
  const found = (message.payload.headers || []).find((item) => item.name.toLowerCase() === name);
  return found ? found.value : "";
}

// One conversation, described by its newest message.
function describe(threadId) {
  const thread = Gmail.Users.Threads.get("me", threadId, {
    format: "metadata",
    metadataHeaders: ["From", "Subject"],
  });
  const messages = thread.messages || [];
  const latest = messages[messages.length - 1];
  const labels = new Set(messages.flatMap((message) => message.labelIds || []));
  return {
    id: threadId,
    from: header(latest, "from"),
    subject: header(messages[0], "subject"),
    preview: (latest.snippet || "").slice(0, PREVIEW_LENGTH),
    received: new Date(Number(latest.internalDate)).toISOString(),
    unread: labels.has("UNREAD"),
    starred: labels.has("STARRED"),
    important: labels.has("IMPORTANT"),
    messages: messages.length,
  };
}

// The part of a message of the wanted type, looked for through its parts.
function findPart(part, type) {
  if (!part) return null;
  if (part.mimeType === type && part.body && part.body.data && !part.filename) return part;
  for (const inner of part.parts || []) {
    const found = findPart(inner, type);
    if (found) return found;
  }
  return null;
}

// Gmail hands a part's text over either as the bytes themselves or written
// in web-safe base64, sometimes without the padding the decoder insists on.
function decode(part) {
  const data = part.body.data;
  if (typeof data !== "string") return Utilities.newBlob(data).getDataAsString("UTF-8");
  const padded = data + "=".repeat((4 - (data.length % 4)) % 4);
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString("UTF-8");
}

// A web page's worth of email as plain words: no styles, scripts or tags.
function withoutTags(page) {
  return page
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "");
}

// What a message says. The plain version if it has one, otherwise the web
// version with its tags taken out (marked, so the server can tidy it).
function textOf(message) {
  try {
    return textIn(message);
  } catch (error) {
    // A message that cannot be decoded still has Gmail's preview of it.
    return { text: message.snippet || "", wasPage: true };
  }
}

function textIn(message) {
  const plain = findPart(message.payload, "text/plain");
  if (plain) return { text: decode(plain).slice(0, MAX_TEXT_LENGTH), wasPage: false };
  const page = findPart(message.payload, "text/html");
  if (page) return { text: withoutTags(decode(page)).slice(0, MAX_TEXT_LENGTH), wasPage: true };
  return { text: message.snippet || "", wasPage: true };
}

// One conversation in full: its newest messages, oldest of them first.
function read(threadId) {
  if (!/^[0-9a-f]{6,32}$/.test(threadId)) throw new Error("That is not a conversation.");
  const thread = Gmail.Users.Threads.get("me", threadId, { format: "full" });
  const messages = (thread.messages || []).slice(-MAX_MESSAGES_READ);
  return {
    id: threadId,
    subject: messages.length ? header(thread.messages[0], "subject") : "",
    left_out: (thread.messages || []).length - messages.length,
    messages: messages.map((message) => {
      const said = textOf(message);
      return {
        from: header(message, "from"),
        received: new Date(Number(message.internalDate)).toISOString(),
        text: said.text,
        was_page: said.wasPage,
      };
    }),
  };
}

function handle(request) {
  if (request.action === "read") return read(String(request.id || ""));
  if (request.action !== "list") throw new Error("Unknown action: " + request.action);
  const count = Math.min(Math.max(Number(request.max) || 15, 1), MAX_THREADS);
  const found = Gmail.Users.Threads.list("me", { q: String(request.query || "in:inbox"), maxResults: count });
  return (found.threads || []).map((thread) => describe(thread.id));
}

function doPost(e) {
  let body;
  try {
    body = { ok: true, result: handle(JSON.parse(e.postData.contents)) };
  } catch (error) {
    body = { ok: false, error: String(error.message || error) };
  }
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
