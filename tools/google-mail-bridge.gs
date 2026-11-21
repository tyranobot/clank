/**
 * Clank's bridge to Gmail. It can only read.
 *
 * This is a Google Apps Script web app. Deployed under your Google account, it
 * gives the display server a private web address that lists recent email
 * matching a Gmail search: who each is from, its subject, and the short
 * preview Gmail shows in the inbox. It never returns a whole message, and it
 * is given permission to read mail only, so it cannot send, change or delete
 * anything.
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
 * Treat that URL like a password: anyone who has it can see who writes to you
 * and about what. To cut off access, open the project, Deploy > Manage
 * deployments, and archive the deployment.
 */

const MAX_THREADS = 30;
const PREVIEW_LENGTH = 200;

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

function handle(request) {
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
