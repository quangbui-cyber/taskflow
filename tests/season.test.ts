import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHRISTMAS_INSPIRATIONS,
  daysUntilChristmas,
  isChristmasWindow,
  parseSeasonMode,
  resolveSeason,
} from "../lib/season";
import { DAILY_INSPIRATIONS, getDailyInspiration } from "../lib/daily-inspiration";

// Giờ Việt Nam = UTC+7.
const vn = (iso: string) => new Date(`${iso}+07:00`);

test("christmas window runs 1 Dec to 6 Jan in Vietnam time", () => {
  assert.equal(isChristmasWindow(vn("2026-11-30T23:59:00")), false);
  assert.equal(isChristmasWindow(vn("2026-12-01T00:00:00")), true);
  assert.equal(isChristmasWindow(vn("2027-01-06T23:59:00")), true);
  assert.equal(isChristmasWindow(vn("2027-01-07T00:00:00")), false);
  // 30/11 17:30 UTC đã là 01/12 ở Việt Nam.
  assert.equal(isChristmasWindow(new Date("2026-11-30T17:30:00Z")), true);
});

test("resolveSeason honours env mode and user opt-out", () => {
  const dec = vn("2026-12-10T09:00:00");
  const jul = vn("2026-07-10T09:00:00");
  assert.equal(resolveSeason(dec, "auto", false), "christmas");
  assert.equal(resolveSeason(jul, "auto", false), null);
  assert.equal(resolveSeason(jul, "christmas", false), "christmas");
  assert.equal(resolveSeason(dec, "off", false), null);
  assert.equal(resolveSeason(dec, "auto", true), null);
});

test("parseSeasonMode defaults to auto", () => {
  assert.equal(parseSeasonMode(undefined), "auto");
  assert.equal(parseSeasonMode(" OFF "), "off");
  assert.equal(parseSeasonMode("christmas"), "christmas");
  assert.equal(parseSeasonMode("tet"), "auto");
});

test("daysUntilChristmas counts down in Vietnam days", () => {
  assert.equal(daysUntilChristmas(vn("2026-12-10T23:00:00")), 15);
  assert.equal(daysUntilChristmas(vn("2026-12-25T08:00:00")), 0);
  assert.equal(daysUntilChristmas(vn("2026-12-26T08:00:00")), null);
  assert.equal(daysUntilChristmas(vn("2027-01-02T08:00:00")), null);
});

test("daily inspiration switches to the christmas set in season", () => {
  const now = vn("2026-12-10T09:00:00");
  const normal = getDailyInspiration("user-1", now).quote;
  const festive = getDailyInspiration("user-1", now, "christmas").quote;
  assert.ok((DAILY_INSPIRATIONS as readonly string[]).includes(normal));
  assert.ok((CHRISTMAS_INSPIRATIONS as readonly string[]).includes(festive));
});
