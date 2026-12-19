import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { billBucket, formatMoney, groupBills, isBill, parseAmount } from "../app/src/bills.js";
import { parseTask } from "../src/index.js";

const TODAY = "2026-12-18";
const t = (line: string) => {
  const task = parseTask(line);
  if (!task) throw new Error(`not a task: ${line}`);
  return { task, line };
};
const bill = (due: string, extra = "") => t(`- [ ] Bill 💰 $10 ${extra} 📅 ${due}`).task;

describe("bills", () => {
  it("recognises bills by the money bag", () => {
    assert.equal(isBill(t("- [ ] Netflix 💰 $20.32 #subscription 📅 2026-12-19").task), true);
    assert.equal(isBill(t("- [ ] Amex Credit Card💰 #bill 📅 2026-12-26").task), true);
    assert.equal(isBill(t("- [ ] Call mom 📅 2026-12-19").task), false);
  });
  it("parses dollar amounts", () => {
    assert.equal(parseAmount("BOA Mortgage 💰 $2,800 #2w"), 2800);
    assert.equal(parseAmount("Geico 💰 $706.57 #2w"), 706.57);
    assert.equal(parseAmount("Cord Blood 💰 $219"), 219);
    assert.equal(parseAmount("Amex Credit Card💰 #2w"), null);
  });
  it("puts bills in the right section at every boundary", () => {
    assert.equal(billBucket(bill("2026-12-17"), TODAY), "overdue");
    assert.equal(billBucket(bill("2026-12-18"), TODAY), "today");
    assert.equal(billBucket(bill("2026-12-19"), TODAY), "week");
    assert.equal(billBucket(bill("2026-12-25"), TODAY), "week"); // 7 days
    assert.equal(billBucket(bill("2026-12-26"), TODAY), "twoWeeks"); // 8 days
    assert.equal(billBucket(bill("2027-01-01"), TODAY), "twoWeeks"); // 14 days
    assert.equal(billBucket(bill("2027-01-02"), TODAY), null); // 15 days, no #1m
    assert.equal(billBucket(bill("2027-01-17", "#1m"), TODAY), "month"); // 30 days
    assert.equal(billBucket(bill("2027-01-02", "#1m"), TODAY), "month"); // 15 days
    assert.equal(billBucket(bill("2027-01-18", "#1m"), TODAY), null); // 31 days
    assert.equal(billBucket(bill("2027-01-10", "#2w"), TODAY), null); // other lead tags do not extend the window
  });
  it("shows #1m bills in the normal sections once they are inside two weeks", () => {
    assert.equal(billBucket(bill("2026-12-30", "#1m"), TODAY), "twoWeeks");
  });
  it("has no due date, no section", () => {
    assert.equal(billBucket(t("- [ ] Bill 💰 $10").task, TODAY), null);
  });
  it("groups in order with totals and a count of bills without an amount", () => {
    const items = [
      t("- [ ] Late 💰 $100 📅 2026-12-10"),
      t("- [ ] Amex 💰 #bill 📅 2026-12-26"),
      t("- [ ] Chase 💰 $50.25 #bill 📅 2026-12-26"),
      t("- [ ] Spotify 💰 $22.58 📅 2026-12-19"),
      t("- [ ] ChatGPT 💰 $20 📅 2026-12-18"),
      t("- [ ] Annual 💰 $288 #1m 📅 2027-01-10"),
      t("- [ ] Far away 💰 $999 📅 2027-06-01"),
      t("- [ ] Not a bill 📅 2026-12-19"),
    ];
    const g = groupBills(items, TODAY);
    assert.deepEqual(g.map((x) => x.bucket), ["overdue", "today", "week", "twoWeeks", "month"]);
    assert.deepEqual(g.map((x) => x.total), [100, 20, 22.58, 50.25, 288]);
    assert.deepEqual(g.map((x) => x.missing), [0, 0, 0, 1, 0]);
    assert.deepEqual(g[3]?.items.map((i) => i.task.description.split(" ")[0]), ["Amex", "Chase"]);
  });
  it("formats money", () => {
    assert.equal(formatMoney(2800), "$2,800");
    assert.equal(formatMoney(706.57), "$706.57");
    assert.equal(formatMoney(1234.5), "$1,234.50");
    assert.equal(formatMoney(0), "$0");
  });
});
