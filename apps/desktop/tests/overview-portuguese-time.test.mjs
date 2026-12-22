import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

const now = new Date("2026-10-14T12:00:00Z");
const ms = now.getTime();

test("Portuguese custom range accepts the examples displayed by the form", () => {
  assert.equal(parseTimeInput("agora", now), ms);
  assert.equal(parseTimeInput("há 1 hora", now), ms - 3_600_000);
  assert.equal(parseTimeInput(" HÁ 2 HORAS ", now), ms - 2 * 3_600_000);
});

test("Portuguese durations use local decimal notation and reject invalid milliseconds", () => {
  for (const [input, difference] of [
    ["há 1,5 horas", 5_400_000], ["há 15 minutos", 900_000],
    ["há 2 dias", 172_800_000], ["há 1 semana", 604_800_000],
  ]) assert.equal(parseTimeInput(input, now), ms - difference);
  assert.equal(parseTimeInput("há 0,000001 minutos", now), null);
  assert.equal(parseTimeInput("há 1" + "0".repeat(400) + " semanas", now), null);
  assert.equal(parseTimeInput("1 hour ago", now), ms - 3_600_000);
  assert.equal(parseTimeInput("1小时前", now), ms - 3_600_000);
});
