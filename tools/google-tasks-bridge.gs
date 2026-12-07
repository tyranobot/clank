/**
 * Clank's bridge to Google Tasks: your to-do and shopping lists.
 *
 * This is a Google Apps Script web app. Deployed under your Google account, it
 * gives the display server a private web address through which the lists in
 * Google Tasks can be read, added to and checked off. Whatever Clank adds
 * shows in the Google Tasks app on your phone, and the other way round.
 *
 * Setup (about five minutes):
 *   1. Go to https://script.google.com and choose "New project".
 *   2. Delete what is in the editor and paste in this whole file.
 *   3. In the left column, beside "Services", click + and add "Tasks API".
 *   4. Click Deploy > New deployment. For "Select type" choose "Web app".
 *        Execute as:      Me
 *        Who has access:  Anyone
 *   5. Click Deploy and approve the access it asks for (your tasks).
 *   6. Copy the "Web app" URL it shows (it ends in /exec) and put it in
 *      config.local.toml under [variables]:
 *          tasks_bridge_url = "https://script.google.com/macros/s/.../exec"
 *   7. Restart the display server.
 *
 * Treat that URL like a password: anyone who has it can change your lists.
 * To cut off access, open the project, Deploy > Manage deployments, and
 * archive the deployment.
 */

const MAX_LISTS = 20;
const MAX_ITEMS = 100;

function allLists() {
  return (Tasks.Tasklists.list({ maxResults: MAX_LISTS }).items || []).map((list) => ({ id: list.id, name: list.title }));
}

// The list with this name, whatever its capitals; made if there is none and
// `make` is set. With no name, the first list, which is the account's own.
function findList(name, make) {
  const lists = allLists();
  if (!name) return lists[0];
  const wanted = String(name).trim().toLowerCase();
  const found = lists.find((list) => list.name.toLowerCase() === wanted);
  if (found) return found;
  if (!make) throw new Error("There is no list called " + name);
  const made = Tasks.Tasklists.insert({ title: String(name).trim() });
  return { id: made.id, name: made.title };
}

function describe(task) {
  return {
    id: task.id,
    title: task.title || "",
    notes: task.notes || "",
    due: task.due || "",
    done: task.status === "completed",
  };
}

function openItems(listId) {
  const found = Tasks.Tasks.list(listId, { showCompleted: false, showHidden: false, maxResults: MAX_ITEMS }).items || [];
  return found
    .filter((task) => (task.title || "").trim())
    .sort((a, b) => String(a.position).localeCompare(String(b.position)))
    .map(describe);
}

function handle(request) {
  switch (request.action) {
    case "list":
      return allLists().map((list) => ({ id: list.id, name: list.name, items: openItems(list.id) }));

    case "add": {
      const title = String(request.title || "").trim();
      if (!title) throw new Error("An item needs a name");
      const list = findList(request.list, true);
      const made = Tasks.Tasks.insert({ title: title, notes: String(request.notes || "") }, list.id);
      return { list: list.name, list_id: list.id, item: describe(made) };
    }

    case "done": {
      const done = Tasks.Tasks.patch({ status: "completed" }, request.list_id, request.id);
      return { list_id: request.list_id, item: describe(done) };
    }

    case "undo": {
      const back = Tasks.Tasks.patch({ status: "needsAction", completed: null }, request.list_id, request.id);
      return { list_id: request.list_id, item: describe(back) };
    }

    default:
      throw new Error("Unknown action: " + request.action);
  }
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
