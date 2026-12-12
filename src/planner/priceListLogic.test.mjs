import test from "node:test";
import assert from "node:assert/strict";
import { searchServices, economics, money, toRange } from "./priceListLogic.js";

const rows = [{ name: "Douga", unit: "per frame", category: "Animation" }, { name: "Key animation", unit: "per cut", category: "Animation" }];

test("search accepts alternate spellings", () => {
  assert.equal(searchServices(rows, "Doga")[0].name, "Douga");
  assert.equal(searchServices(rows, "genga")[0].name, "Key animation");
});

test("profit and margin", () => {
  assert.deepEqual(economics([210, 260], [150, 150]).profit, [60, 110]);
  assert.ok(economics([210, 260], [150, 150]).margin[0] < 0.35);
  assert.ok(Math.abs(economics([100, 200]).margin[0] - 0.35) < 1e-9);
  assert.equal(money([34, 44], "JPY"), "¥5,474 to ¥7,084");
});

test("search stays on the named service but includes the genga package", () => {
  const list = ["Key animation", "Key pose correction", "Layout + Genga package"].map((name) => ({ name, unit: "per cut", category: "Animation" }));
  assert.deepEqual(searchServices(list, "key animation").map((r) => r.name), ["Key animation"]);
  assert.deepEqual(searchServices(list, "genga").map((r) => r.name), ["Key animation", "Layout + Genga package"]);
});

test("cost ranges do not produce false losses, and pay-up-to rounds down", () => {
  assert.ok(economics([77, 124], [50, 80]).margin.every((m) => m >= 0.35));
  assert.equal(money([22.108, 22.108], "USD", true), "$22.10");
});

test("stored prices and costs must be exactly two finite numbers", () => {
  assert.deepEqual(toRange([77, 124]), [77, 124]);
  assert.deepEqual(toRange(["50", "80"]), [50, 80]);
  for (const bad of [undefined, null, {}, "77", [], [77], [77, 124, 150], [77, null], [77, "x"], ["", 5], [NaN, 1], [1, Infinity]]) {
    assert.equal(toRange(bad), null, JSON.stringify(bad));
  }
});

test("economics returns [low, high] pairs and keeps the target-margin ceiling without a cost", () => {
  const e = economics([100, 200]);
  assert.equal(e.pay.length, 2); assert.equal(e.profit.length, 2); assert.equal(e.margin.length, 2);
  assert.deepEqual(e.pay, [65, 130]);
  assert.deepEqual(e.profit, [35, 70]);
  assert.equal(money(e.profit, "USD"), "$35 to $70");
  assert.deepEqual(economics([100, 200], null).pay, [65, 130]);
});
