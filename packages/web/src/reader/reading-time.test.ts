import { expect, it } from "vitest";
import { suggestedMinutes } from "./reading-time.js";

it("prefills the duration in the goal without treating chapter numbers as minutes", () => {
  expect(suggestedMinutes("先看第十章，再花一个半小时读原文。")).toBe(90);
  expect(suggestedMinutes("用两小时三十分钟读完这段论证")).toBe(150);
  expect(suggestedMinutes("我有一百二十分钟")).toBe(120);
  expect(suggestedMinutes("I have twenty-five minutes for chapter 5.")).toBe(25);
  expect(suggestedMinutes("Give me one and a half hours.")).toBe(90);
  expect(suggestedMinutes("Read for half an hour.")).toBe(30);
  expect(suggestedMinutes("Start with chapter 5.")).toBeUndefined();
});
