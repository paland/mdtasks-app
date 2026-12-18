import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addMonths,
  appendTask,
  completeAt,
  completeTask,
  diffDays,
  isValidDate,
  nextDate,
  parseDocument,
  parseRecurrence,
  parseTask,
  reopenAt,
  serializeTask,
  weekday,
} from "../src/index.js";

const TODAY = "2026-12-18"; // a Friday

/** Next due date for a task line completed on `today`. */
function nextDue(line: string, today = TODAY): string | null {
  const t = parseTask(line);
  assert.ok(t, `should parse: ${line}`);
  return completeTask(t, today).next?.due ?? null;
}

describe("dates", () => {
  it("validates real calendar dates only", () => {
    assert.equal(isValidDate("2026-02-28"), true);
    assert.equal(isValidDate("2026-02-30"), false);
    assert.equal(isValidDate("2028-02-29"), true);
    assert.equal(isValidDate("2026-2-3"), false);
  });
  it("clamps month arithmetic to month end", () => {
    assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
    assert.equal(addMonths("2028-01-31", 1), "2028-02-29");
    assert.equal(addMonths("2026-11-30", 3), "2027-02-28");
    assert.equal(addMonths("2026-01-15", -2), "2025-11-15");
  });
  it("computes weekday and day differences", () => {
    assert.equal(weekday(TODAY), 5);
    assert.equal(diffDays("2026-12-18", "2027-01-01"), 14);
    assert.equal(diffDays("2027-01-01", "2026-12-18"), -14);
  });
});

describe("parseRecurrence", () => {
  it("parses the supported forms", () => {
    assert.deepEqual(parseRecurrence("every day"), { interval: 1, unit: "day", whenDone: false });
    assert.deepEqual(parseRecurrence("Every 3 Days"), { interval: 3, unit: "day", whenDone: false });
    assert.deepEqual(parseRecurrence("every week when done"), { interval: 1, unit: "week", whenDone: true });
    assert.deepEqual(parseRecurrence("every 2 months"), { interval: 2, unit: "month", whenDone: false });
    assert.deepEqual(parseRecurrence("every month on the 1st"), {
      interval: 1, unit: "month", dayOfMonth: 1, whenDone: false,
    });
    assert.deepEqual(parseRecurrence("every month on the last day"), {
      interval: 1, unit: "month", dayOfMonth: "last", whenDone: false,
    });
    assert.deepEqual(parseRecurrence("every monday, wednesday"), {
      interval: 1, unit: "week", weekdays: [1, 3], whenDone: false,
    });
    assert.deepEqual(parseRecurrence("every 2 weeks on friday and monday when done"), {
      interval: 2, unit: "week", weekdays: [1, 5], whenDone: true,
    });
    assert.deepEqual(parseRecurrence("every weekday")?.weekdays, [1, 2, 3, 4, 5]);
  });
  it("rejects nonsense", () => {
    assert.equal(parseRecurrence("every blue moon"), null);
    assert.equal(parseRecurrence("every 0 days"), null);
    assert.equal(parseRecurrence("every month on the 32nd"), null);
    assert.equal(parseRecurrence("weekly"), null);
    assert.equal(parseRecurrence("every monday, funday"), null);
  });
});

describe("real-world line shapes", () => {
  it("accepts 'every week on <day>'", () => {
    assert.deepEqual(parseRecurrence("every week on Wednesday")?.weekdays, [3]);
    assert.equal(nextDue("- [ ] a 🔁 every week on Wednesday 📅 2026-12-23"), "2026-12-30");
    assert.equal(nextDue("- [ ] a 🔁 every 2 weeks on Wednesday 📅 2026-12-23"), "2027-01-06");
  });
  it("ends the repeat rule at the first #tag", () => {
    const t = parseTask("- [ ] Backblaze 💰 $396 📅 2027-02-28 🔁 every year  #1m #autopay #subscription")!;
    assert.equal(t.recurrenceText, "every year");
    assert.equal(t.recurrence?.interval, 1);
    assert.equal(t.description, "Backblaze 💰 $396 #1m #autopay #subscription");
    assert.equal(t.due, "2027-02-28");
    const u = parseTask("- [ ] Replace headgear 📅 2027-01-02 🔁 every 6 months when done  #medical")!;
    assert.equal(u.recurrenceText, "every 6 months when done");
    assert.equal(u.recurrence?.whenDone, true);
    assert.equal(u.description, "Replace headgear #medical");
  });
  it("keeps an unrecognised rule separate from the tags", () => {
    const t = parseTask("- [ ] Dropbox 💰 $119.99 📅 2027-05-20 🔁 every 05 02  #1m #autopay")!;
    assert.equal(t.recurrenceText, "every 05 02");
    assert.equal(t.recurrence, null);
    assert.equal(t.description, "Dropbox 💰 $119.99 #1m #autopay");
  });
  it("completes a task whose tags follow the rule", () => {
    assert.equal(nextDue("- [ ] Cord Blood 📅 2027-11-16 🔁 every year #autopay #bill"), "2028-11-16");
  });
});

describe("parseTask / serializeTask", () => {
  it("parses metadata in any order and keeps tags in the description", () => {
    const t = parseTask("- [ ] Pay rent #bills 🔁 every month 📅 2026-01-01");
    assert.ok(t);
    assert.equal(t.description, "Pay rent #bills");
    assert.equal(t.due, "2026-01-01");
    assert.equal(t.recurrenceText, "every month");
    const t2 = parseTask("- [ ] Pay rent 📅 2026-01-01 🔁 every month");
    assert.equal(t2?.recurrenceText, "every month");
    assert.equal(t2?.description, "Pay rent");
  });
  it("keeps 'when done' as part of the rule", () => {
    const t = parseTask("- [ ] Water plants 🔁 every 3 days when done 📅 2026-01-01");
    assert.equal(t?.recurrenceText, "every 3 days when done");
    assert.equal(t?.recurrence?.whenDone, true);
    assert.equal(t?.due, "2026-01-01");
  });
  it("parses indent, marker and done state", () => {
    const t = parseTask("  * [x] shipped ✅ 2026-01-02");
    assert.equal(t?.indent, "  ");
    assert.equal(t?.marker, "*");
    assert.equal(t?.status, "x");
    assert.equal(t?.done, "2026-01-02");
  });
  it("ignores non-task lines", () => {
    for (const l of ["# Heading", "- plain bullet", "just text", "", "[ ] no marker"]) {
      assert.equal(parseTask(l), null, l);
    }
  });
  it("leaves invalid dates in the description", () => {
    const t = parseTask("- [ ] foo 📅 2026-02-30");
    assert.equal(t?.due, null);
    assert.equal(t?.description, "foo 📅 2026-02-30");
  });
  it("round-trips canonical lines exactly", () => {
    const lines = [
      "- [ ] Plain task",
      "- [ ] Pay rent #bills 🔁 every month 📅 2026-01-01",
      "- [ ] Full ➕ 2026-01-01 🛫 2026-01-02 ⏳ 2026-01-03 📅 2026-01-04",
      "- [x] Done 🔁 every week when done 📅 2026-01-04 ✅ 2026-01-05",
      "    - [ ] nested ⏫ 📅 2026-01-04",
      "- [ ] Unknown rule 🔁 every blue moon",
    ];
    for (const l of lines) assert.equal(serializeTask(parseTask(l)!), l);
  });
  it("accepts emoji with variation selectors", () => {
    const t = parseTask("- [ ] x 📅\uFE0F 2026-01-01");
    assert.equal(t?.due, "2026-01-01");
  });
});

describe("fixed recurrence (counts from the due date)", () => {
  it("days, weeks, years", () => {
    assert.equal(nextDue("- [ ] a 🔁 every day 📅 2026-12-18"), "2026-12-19");
    assert.equal(nextDue("- [ ] a 🔁 every 2 weeks 📅 2026-12-18"), "2027-01-01");
    assert.equal(nextDue("- [ ] a 🔁 every year 📅 2028-02-29"), "2029-02-28");
  });
  it("is based on the due date, not the completion date", () => {
    // completed late: next one is still one week after the original due date
    assert.equal(nextDue("- [ ] a 🔁 every week 📅 2026-12-01"), "2026-12-08");
  });
  it("months clamp to month end", () => {
    assert.equal(nextDue("- [ ] a 🔁 every month 📅 2026-01-31"), "2026-02-28");
  });
  it("month on a given day or the last day", () => {
    assert.equal(nextDue("- [ ] a 🔁 every month on the 15th 📅 2026-01-10"), "2026-01-15");
    assert.equal(nextDue("- [ ] a 🔁 every month on the 15th 📅 2026-01-15"), "2026-02-15");
    assert.equal(nextDue("- [ ] a 🔁 every month on the last 📅 2026-01-31"), "2026-02-28");
    assert.equal(nextDue("- [ ] a 🔁 every month on the last 📅 2026-02-28"), "2026-03-31");
    assert.equal(nextDue("- [ ] a 🔁 every month on the 31st 📅 2026-01-31"), "2026-02-28");
    assert.equal(nextDue("- [ ] a 🔁 every month on the 31st 📅 2026-02-28"), "2026-03-31");
    assert.equal(nextDue("- [ ] a 🔁 every 3 months on the 1st 📅 2026-11-01"), "2027-02-01");
  });
  it("weekdays and weekday lists", () => {
    assert.equal(nextDue("- [ ] a 🔁 every weekday 📅 2026-12-18"), "2026-12-21"); // Fri -> Mon
    assert.equal(nextDue("- [ ] a 🔁 every weekday 📅 2026-12-21"), "2026-12-22");
    assert.equal(nextDue("- [ ] a 🔁 every monday, wednesday 📅 2026-12-21"), "2026-12-23");
    assert.equal(nextDue("- [ ] a 🔁 every monday, wednesday 📅 2026-12-23"), "2026-12-28");
    assert.equal(nextDue("- [ ] a 🔁 every 2 weeks on monday 📅 2026-12-21"), "2027-01-04");
    assert.equal(nextDue("- [ ] a 🔁 every 2 weeks on monday, wednesday 📅 2026-12-21"), "2026-12-23");
    assert.equal(nextDue("- [ ] a 🔁 every 2 weeks on monday, wednesday 📅 2026-12-23"), "2027-01-04");
  });
  it("shifts scheduled and start dates by the same offset", () => {
    const t = parseTask("- [ ] a 🔁 every week 🛫 2026-12-14 ⏳ 2026-12-16 📅 2026-12-18")!;
    const n = completeTask(t, TODAY).next!;
    assert.equal(n.start, "2026-12-21");
    assert.equal(n.scheduled, "2026-12-23");
    assert.equal(n.due, "2026-12-25");
  });
  it("falls back to scheduled, then start, when there is no due date", () => {
    const t = parseTask("- [ ] a 🔁 every week ⏳ 2026-12-16")!;
    const n = completeTask(t, TODAY).next!;
    assert.equal(n.scheduled, "2026-12-23");
    assert.equal(n.due, null);
  });
});

describe("recurrence from completion ('when done')", () => {
  it("counts from the completion date, not the due date", () => {
    assert.equal(nextDue("- [ ] a 🔁 every week when done 📅 2026-12-01"), "2026-12-25");
    assert.equal(nextDue("- [ ] a 🔁 every 3 days when done 📅 2026-12-01"), "2026-12-21");
    assert.equal(nextDue("- [ ] a 🔁 every month when done 📅 2026-10-01"), "2027-01-18");
    assert.equal(nextDue("- [ ] a 🔁 every month when done 📅 2026-10-01", "2026-01-31"), "2026-02-28");
  });
  it("works with weekday rules", () => {
    assert.equal(nextDue("- [ ] a 🔁 every monday when done 📅 2026-12-01"), "2026-12-21");
    assert.equal(nextDue("- [ ] a 🔁 every weekday when done 📅 2026-12-01"), "2026-12-21");
  });
  it("keeps the offset between dates", () => {
    const t = parseTask("- [ ] a 🔁 every day when done ⏳ 2026-12-08 📅 2026-12-10")!;
    const n = completeTask(t, TODAY).next!;
    assert.equal(n.due, "2026-12-19");
    assert.equal(n.scheduled, "2026-12-17");
  });
  it("gives an undated recurring task a due date", () => {
    assert.equal(nextDue("- [ ] water plants 🔁 every 3 days when done"), "2026-12-21");
    assert.equal(nextDue("- [ ] water plants 🔁 every 3 days"), "2026-12-21");
  });
});

describe("completeTask", () => {
  it("records the completion date and resets the next occurrence", () => {
    const t = parseTask("- [ ] a ➕ 2026-12-01 🔁 every week 📅 2026-12-18")!;
    const r = completeTask(t, TODAY);
    assert.equal(r.completed.status, "x");
    assert.equal(r.completed.done, TODAY);
    assert.equal(r.next?.status, " ");
    assert.equal(r.next?.done, null);
    assert.equal(r.next?.created, TODAY);
    assert.equal(r.next?.recurrenceText, "every week");
  });
  it("produces no next occurrence for a plain task", () => {
    const r = completeTask(parseTask("- [ ] a 📅 2026-12-18")!, TODAY);
    assert.equal(r.next, null);
    assert.equal(r.completed.done, TODAY);
  });
  it("warns on an unrecognised rule and creates nothing", () => {
    const r = completeTask(parseTask("- [ ] a 🔁 every blue moon 📅 2026-12-18")!, TODAY);
    assert.equal(r.next, null);
    assert.match(r.warning ?? "", /blue moon/);
    assert.equal(r.completed.done, TODAY);
  });
  it("is a no-op on an already completed task", () => {
    const t = parseTask("- [x] a 🔁 every week 📅 2026-12-18 ✅ 2026-12-18")!;
    const r = completeTask(t, "2026-12-19");
    assert.equal(r.next, null);
    assert.equal(r.completed.done, "2026-12-18");
  });
  it("nextDate always moves forward", () => {
    for (const rule of ["every day", "every week", "every month", "every year", "every weekday",
      "every 2 weeks on tuesday", "every month on the last"]) {
      const r = parseRecurrence(rule)!;
      let d = "2026-12-18";
      for (let i = 0; i < 50; i++) {
        const n = nextDate(r, d);
        assert.ok(n > d, `${rule}: ${n} should be after ${d}`);
        d = n;
      }
    }
  });
});

describe("documents", () => {
  const doc = [
    "# Tasks",
    "",
    "- [ ] Pay rent 🔁 every month on the 1st 📅 2026-12-01",
    "- [ ] Call mom",
    "",
  ].join("\n");

  it("lists tasks with line numbers", () => {
    const tasks = parseDocument(doc);
    assert.deepEqual(tasks.map((t) => t.line), [2, 3]);
    assert.equal(tasks[1]?.task.description, "Call mom");
  });
  it("completes a recurring task, noting the completion and adding the next one below", () => {
    const r = completeAt(doc, 2, TODAY);
    assert.equal(
      r.markdown,
      [
        "# Tasks",
        "",
        "- [x] Pay rent 🔁 every month on the 1st 📅 2026-12-01 ✅ 2026-12-18",
        "- [ ] Pay rent 🔁 every month on the 1st 📅 2027-01-01",
        "- [ ] Call mom",
        "",
      ].join("\n"),
    );
  });
  it("can place the next occurrence above", () => {
    const r = completeAt(doc, 2, TODAY, { nextPlacement: "above" });
    const lines = r.markdown.split("\n");
    assert.equal(lines[2], "- [ ] Pay rent 🔁 every month on the 1st 📅 2027-01-01");
    assert.equal(lines[3], "- [x] Pay rent 🔁 every month on the 1st 📅 2026-12-01 ✅ 2026-12-18");
  });
  it("completes a plain task without touching other lines", () => {
    const r = completeAt(doc, 3, TODAY);
    assert.equal(r.markdown, doc.replace("- [ ] Call mom", "- [x] Call mom ✅ 2026-12-18"));
  });
  it("preserves CRLF line endings and the trailing newline", () => {
    const crlf = "- [ ] a 🔁 every day 📅 2026-12-18\r\n- [ ] b\r\n";
    const r = completeAt(crlf, 0, TODAY);
    assert.equal(
      r.markdown,
      "- [x] a 🔁 every day 📅 2026-12-18 ✅ 2026-12-18\r\n- [ ] a 🔁 every day 📅 2026-12-19\r\n- [ ] b\r\n",
    );
  });
  it("refuses stale or invalid edits", () => {
    assert.throws(() => completeAt(doc, 3, TODAY, { expectedRaw: "- [ ] Something else" }), /changed/);
    assert.throws(() => completeAt(doc, 0, TODAY), /not a task/);
    assert.throws(() => completeAt(doc, 99, TODAY), /No line/);
    const done = completeAt(doc, 3, TODAY).markdown;
    assert.throws(() => completeAt(done, 3, TODAY), /already completed/);
  });
  it("reopens a completed task", () => {
    const done = completeAt(doc, 3, TODAY).markdown;
    assert.equal(reopenAt(done, 3), doc);
  });
  it("appends tasks", () => {
    assert.equal(appendTask("", "- [ ] a"), "- [ ] a\n");
    assert.equal(appendTask("- [ ] a\n", "- [ ] b"), "- [ ] a\n- [ ] b\n");
    assert.equal(appendTask("- [ ] a", "- [ ] b"), "- [ ] a\n- [ ] b\n");
    assert.equal(appendTask("- [ ] a\r\n", "- [ ] b"), "- [ ] a\r\n- [ ] b\r\n");
  });
});
