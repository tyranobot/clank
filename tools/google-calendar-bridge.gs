/**
 * Clank's bridge to Google Calendar.
 *
 * This is a Google Apps Script web app. Deployed under your Google account, it
 * gives the display server a private web address through which events on your
 * calendar can be listed, added, changed and deleted.
 *
 * Setup (about five minutes):
 *   1. Go to https://script.google.com and choose "New project".
 *   2. Delete what is in the editor and paste in this whole file.
 *   3. Click Deploy > New deployment. For "Select type" choose "Web app".
 *        Execute as:      Me
 *        Who has access:  Anyone
 *   4. Click Deploy and approve the access it asks for (your calendar).
 *   5. Copy the "Web app" URL it shows (it ends in /exec) and put it in
 *      config.local.toml under [variables]:
 *          calendar_bridge_url = "https://script.google.com/macros/s/.../exec"
 *   6. Restart the display server.
 *
 * Treat that URL like a password: anyone who has it can change your calendar.
 * To cut off access, open the project, Deploy > Manage deployments, and
 * archive the deployment.
 *
 * To bring a script you deployed earlier up to date (the display says so when
 * it wants something this file has and yours does not, such as events that
 * repeat): open the project, replace what is in the editor with this whole
 * file, then Deploy > Manage deployments, the pencil, Version: "New version",
 * Deploy. The address stays the same.
 */

// What this script can do, told to the display with each list of events:
// 2 added events that repeat.
const VERSION = 2;

// Leave blank for your main calendar, or put another calendar's ID here.
const CALENDAR_ID = "";

function openCalendar() {
  return CALENDAR_ID ? CalendarApp.getCalendarById(CALENDAR_ID) : CalendarApp.getDefaultCalendar();
}

function describe(event) {
  return {
    id: event.getId(),
    title: event.getTitle(),
    start: event.getStartTime().toISOString(),
    end: event.getEndTime().toISOString(),
    all_day: event.isAllDayEvent(),
    location: event.getLocation(),
    description: event.getDescription(),
    recurring: event.isRecurringEvent(),
  };
}

// "2026-12-25" as midnight in the calendar's own time zone.
function parseDay(text) {
  const parts = text.split("-").map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

const WEEKDAYS = [
  CalendarApp.Weekday.SUNDAY,
  CalendarApp.Weekday.MONDAY,
  CalendarApp.Weekday.TUESDAY,
  CalendarApp.Weekday.WEDNESDAY,
  CalendarApp.Weekday.THURSDAY,
  CalendarApp.Weekday.FRIDAY,
  CalendarApp.Weekday.SATURDAY,
];

// How an event repeats, as the calendar wants it told. `repeat` is
// { every, unit, days, until }: every so many days, weeks, months or years;
// for weeks, on which days of the week (0 is Sunday); until a last day, if any.
function recurrence(repeat) {
  const start = CalendarApp.newRecurrence();
  let rule;
  if (repeat.unit === "day") rule = start.addDailyRule();
  else if (repeat.unit === "week") rule = start.addWeeklyRule();
  else if (repeat.unit === "month") rule = start.addMonthlyRule();
  else if (repeat.unit === "year") rule = start.addYearlyRule();
  else throw new Error("An event repeats by the day, week, month or year.");
  rule = rule.interval(Math.max(1, Number(repeat.every) || 1));
  if (repeat.unit === "week" && repeat.days && repeat.days.length) {
    rule = rule.onlyOnWeekdays(repeat.days.map(function (day) { return WEEKDAYS[day]; }));
  }
  if (repeat.until) {
    const last = parseDay(repeat.until);
    last.setHours(23, 59, 59);
    rule = rule.until(last);
  }
  return rule;
}

function findEvent(calendar, id) {
  const event = calendar.getEventById(id);
  if (!event) throw new Error("There is no event with that id.");
  return event;
}

function handle(request) {
  const calendar = openCalendar();
  switch (request.action) {
    case "list":
      return { version: VERSION, events: calendar.getEvents(new Date(request.start), new Date(request.end)).map(describe) };

    case "create": {
      const details = { location: request.location || "", description: request.description || "" };
      if (request.repeat) {
        // A series is not an event with a time of its own, so what comes
        // back is put together from what was asked for.
        const first = request.all_day ? parseDay(request.start) : new Date(request.start);
        const series = request.all_day
          ? calendar.createAllDayEventSeries(request.title, first, recurrence(request.repeat), details)
          : calendar.createEventSeries(request.title, first, new Date(request.end), recurrence(request.repeat), details);
        const ends = request.all_day ? new Date(first.getTime() + 24 * 60 * 60 * 1000) : new Date(request.end);
        return {
          id: series.getId(),
          title: request.title,
          start: first.toISOString(),
          end: ends.toISOString(),
          all_day: Boolean(request.all_day),
          location: details.location,
          description: details.description,
          recurring: true,
        };
      }
      if (!request.all_day) {
        return describe(calendar.createEvent(request.title, new Date(request.start), new Date(request.end), details));
      }
      const first = parseDay(request.start);
      const event = request.end
        ? calendar.createAllDayEvent(request.title, first, parseDay(request.end), details)
        : calendar.createAllDayEvent(request.title, first, details);
      return describe(event);
    }

    case "update": {
      const event = findEvent(calendar, request.id);
      if (request.title != null) event.setTitle(request.title);
      if (request.location != null) event.setLocation(request.location);
      if (request.description != null) event.setDescription(request.description);
      if (request.start != null || request.end != null) {
        if (event.isAllDayEvent()) {
          const first = request.start != null ? parseDay(request.start) : event.getAllDayStartDate();
          if (request.end != null) event.setAllDayDates(first, parseDay(request.end));
          else event.setAllDayDate(first);
        } else {
          const start = request.start != null ? new Date(request.start) : event.getStartTime();
          const end = request.end != null ? new Date(request.end) : event.getEndTime();
          event.setTime(start, end);
        }
      }
      return describe(event);
    }

    case "delete": {
      const event = findEvent(calendar, request.id);
      const removed = describe(event);
      event.deleteEvent();
      return removed;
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
