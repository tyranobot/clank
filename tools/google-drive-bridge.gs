/**
 * Clank's bridge to Google Drive.
 *
 * This is a Google Apps Script web app. Deployed under your Google account, it
 * gives the display server a private web address through which the files you
 * own in Drive can be found and read, new Docs and Sheets can be made, and
 * existing Docs and Sheets can be added to or changed.
 *
 * What it will not do, because nothing below does it: share a file or change
 * who can see it, delete or trash anything, rename or move a file, or touch a
 * file that somebody else owns. Google's permission screen asks for more than
 * that (it has no narrower permission that still lets a script find your
 * files), so these limits are this script's own. Read it before deploying.
 *
 * Setup (about five minutes):
 *   1. Go to https://script.google.com and choose "New project". Make it a
 *      new one, separate from the calendar and mail bridges.
 *   2. Delete what is in the editor and paste in this whole file.
 *   3. Click Deploy > New deployment. For "Select type" choose "Web app".
 *        Execute as:      Me
 *        Who has access:  Anyone
 *   4. Click Deploy and approve the access it asks for (your Drive, Docs,
 *      Sheets and Slides).
 *   5. Copy the "Web app" URL it shows (it ends in /exec) and put it in
 *      config.local.toml under [variables]:
 *          drive_bridge_url = "https://script.google.com/macros/s/.../exec"
 *      It is read at Clank's next request; nothing needs restarting.
 *
 * Treat that URL like a password: anyone who has it can read and change your
 * files. To cut off access, open the project, Deploy > Manage deployments,
 * and archive the deployment.
 *
 * Updating a bridge that is already deployed (the address stays the same):
 * replace everything in Code.gs with this whole file, save, then Deploy >
 * Manage deployments > the pencil > Version: New version > Deploy.
 */

// The most files one answer lists, and the most text one read returns.
const MAX_FILES = 25;
const MAX_LOOKED_AT = 300;
const MAX_TEXT = 20000;
const MAX_ROWS = 200;
const MAX_COLUMNS = 26;
const RECENT_DAYS = 30;

const KINDS = {
  "application/vnd.google-apps.document": "doc",
  "application/vnd.google-apps.spreadsheet": "sheet",
  "application/vnd.google-apps.presentation": "slides",
  "application/vnd.google-apps.folder": "folder",
  "application/pdf": "pdf",
};
const TYPES = { doc: "application/vnd.google-apps.document", sheet: "application/vnd.google-apps.spreadsheet", slides: "application/vnd.google-apps.presentation", pdf: "application/pdf" };

function mine(item) {
  const owner = item.getOwner();
  return Boolean(owner) && owner.getEmail() === Session.getEffectiveUser().getEmail();
}

function kindOf(type) {
  if (KINDS[type]) return KINDS[type];
  if (type.indexOf("text/") === 0 || type === "application/json") return "text";
  if (type.indexOf("image/") === 0) return "image";
  return "other";
}

function describe(file) {
  const parents = file.getParents();
  return {
    id: file.getId(),
    name: file.getName(),
    kind: kindOf(file.getMimeType()),
    modified: file.getLastUpdated().toISOString(),
    folder: parents.hasNext() ? parents.next().getName() : "",
  };
}

function describeFolder(folder) {
  return { id: folder.getId(), name: folder.getName(), kind: "folder", modified: folder.getLastUpdated().toISOString() };
}

// A file of the person's own, or an error fit to say aloud.
function ownFile(id) {
  let file;
  try {
    file = DriveApp.getFileById(id);
  } catch (error) {
    throw new Error("There is no file with that id.");
  }
  if (file.isTrashed()) throw new Error("That file is in the trash.");
  if (!mine(file)) throw new Error("That file belongs to somebody else, so it is out of reach.");
  return file;
}

function ownFolder(id) {
  if (!id) return DriveApp.getRootFolder();
  let folder;
  try {
    folder = DriveApp.getFolderById(id);
  } catch (error) {
    throw new Error("There is no folder with that id.");
  }
  if (!mine(folder)) throw new Error("That folder belongs to somebody else, so it is out of reach.");
  return folder;
}

function quoted(text) {
  return "'" + String(text).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

// Up to MAX_FILES files matching a Drive search, newest change first.
function found(query) {
  const files = DriveApp.searchFiles(query + " and 'me' in owners and trashed = false");
  const list = [];
  while (files.hasNext() && list.length < MAX_LOOKED_AT) list.push(files.next());
  list.sort((a, b) => b.getLastUpdated() - a.getLastUpdated());
  return list.slice(0, MAX_FILES).map(describe);
}

function ownDoc(id) {
  const file = ownFile(id);
  if (kindOf(file.getMimeType()) !== "doc") throw new Error("That file is not a Google Doc.");
  return DocumentApp.openById(id);
}

function ownSheet(id, name) {
  const file = ownFile(id);
  if (kindOf(file.getMimeType()) !== "sheet") throw new Error("That file is not a Google Sheet.");
  const book = SpreadsheetApp.openById(id);
  const sheet = name ? book.getSheetByName(name) : book.getSheets()[0];
  if (!sheet) throw new Error("That spreadsheet has no sheet named " + name + ".");
  return { book: book, sheet: sheet };
}

// Rows of cells as text, every row the same width, as Sheets requires.
function squared(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error("Give at least one row.");
  if (rows.length > MAX_ROWS) throw new Error("That is too many rows at once; " + MAX_ROWS + " at most.");
  const width = Math.max.apply(null, rows.map((row) => (Array.isArray(row) ? row.length : 1)));
  if (width > MAX_COLUMNS) throw new Error("That is too many columns; " + MAX_COLUMNS + " at most.");
  return rows.map((row) => {
    const cells = (Array.isArray(row) ? row : [row]).map((cell) => (cell == null ? "" : cell));
    while (cells.length < width) cells.push("");
    return cells;
  });
}

function addLines(body, text) {
  String(text).split("\n").forEach((line) => body.appendParagraph(line));
}

function slice(text, start) {
  const from = Math.max(0, Number(start) || 0);
  return { text: text.slice(from, from + MAX_TEXT), start: from, length: text.length, more: text.length > from + MAX_TEXT };
}

function read(request) {
  const file = ownFile(request.id);
  const kind = kindOf(file.getMimeType());
  const about = describe(file);
  if (kind === "doc") {
    return Object.assign(about, slice(DocumentApp.openById(request.id).getBody().getText(), request.start));
  }
  if (kind === "sheet") {
    const held = ownSheet(request.id, request.sheet);
    const first = Math.max(1, Number(request.start) || 1);
    const rows = held.sheet.getLastRow();
    const columns = Math.min(held.sheet.getLastColumn(), MAX_COLUMNS);
    const count = Math.min(MAX_ROWS, rows - first + 1);
    return Object.assign(about, {
      sheets: held.book.getSheets().map((sheet) => sheet.getName()),
      sheet: held.sheet.getName(),
      first_row: first,
      total_rows: rows,
      rows: count > 0 && columns > 0 ? held.sheet.getRange(first, 1, count, columns).getDisplayValues() : [],
      more: rows > first + count - 1,
    });
  }
  if (kind === "slides") {
    const text = SlidesApp.openById(request.id).getSlides().map((slide, at) => {
      const words = slide.getShapes().map((shape) => shape.getText().asString().trim()).filter(Boolean);
      return "Slide " + (at + 1) + "\n" + words.join("\n");
    }).join("\n\n");
    return Object.assign(about, slice(text, request.start));
  }
  if (kind === "text") {
    if (file.getSize() > 2000000) throw new Error("That file is too large to read.");
    return Object.assign(about, slice(file.getBlob().getDataAsString(), request.start));
  }
  throw new Error("Only Docs, Sheets, Slides and plain text files can be read; this is a " + kind + " file.");
}

function handle(request) {
  switch (request.action) {
    case "search": {
      const words = quoted(request.query || "");
      let query = "(title contains " + words + " or fullText contains " + words + ")";
      if (request.kind && TYPES[request.kind]) query += " and mimeType = " + quoted(TYPES[request.kind]);
      return found(query);
    }

    case "recent": {
      const since = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString();
      return found("modifiedDate > " + quoted(since) + " and mimeType != 'application/vnd.google-apps.folder'");
    }

    case "list": {
      const folder = ownFolder(request.id);
      const items = [];
      const folders = folder.getFolders();
      while (folders.hasNext() && items.length < 100) items.push(describeFolder(folders.next()));
      const files = folder.getFiles();
      while (files.hasNext() && items.length < 100) items.push(describe(files.next()));
      return { folder: folder.getName(), items: items };
    }

    case "read":
      return read(request);

    case "create": {
      const folder = request.folder ? ownFolder(request.folder) : null;
      const title = String(request.title || "").slice(0, 200);
      if (!title) throw new Error("A new file needs a title.");
      let id;
      if (request.kind === "sheet") {
        const book = SpreadsheetApp.create(title);
        if (request.rows) {
          const rows = squared(request.rows);
          book.getSheets()[0].getRange(1, 1, rows.length, rows[0].length).setValues(rows);
        }
        id = book.getId();
      } else {
        const doc = DocumentApp.create(title);
        if (request.text) doc.getBody().setText(String(request.text));
        doc.saveAndClose();
        id = doc.getId();
      }
      const file = DriveApp.getFileById(id);
      if (folder) file.moveTo(folder);
      return Object.assign(describe(file), { link: file.getUrl() });
    }

    case "add_text": {
      const doc = ownDoc(request.id);
      addLines(doc.getBody(), request.text || "");
      doc.saveAndClose();
      return describe(ownFile(request.id));
    }

    case "set_text": {
      const doc = ownDoc(request.id);
      doc.getBody().setText(String(request.text || ""));
      doc.saveAndClose();
      return describe(ownFile(request.id));
    }

    case "replace_text": {
      const doc = ownDoc(request.id);
      const find = String(request.find || "");
      if (!find) throw new Error("Say which words to replace.");
      const body = doc.getBody();
      const before = body.getText();
      const times = before.split(find).length - 1;
      if (!times) throw new Error("Those words are not in the document.");
      // replaceText takes a pattern, so the words are made literal first.
      body.replaceText(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), String(request.replace || ""));
      doc.saveAndClose();
      return Object.assign(describe(ownFile(request.id)), { replaced: times });
    }

    case "set_cells": {
      const held = ownSheet(request.id, request.sheet);
      const rows = squared(request.rows);
      const corner = held.sheet.getRange(String(request.cell || "A1"));
      held.sheet.getRange(corner.getRow(), corner.getColumn(), rows.length, rows[0].length).setValues(rows);
      return Object.assign(describe(ownFile(request.id)), { sheet: held.sheet.getName(), rows_written: rows.length });
    }

    case "add_rows": {
      const held = ownSheet(request.id, request.sheet);
      const rows = squared(request.rows);
      held.sheet.getRange(held.sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
      return Object.assign(describe(ownFile(request.id)), { sheet: held.sheet.getName(), rows_written: rows.length });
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
