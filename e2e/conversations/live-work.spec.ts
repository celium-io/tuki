import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ hasTouch: true });
test("command output follows both viewers while a different job stops", async ({
  workspace,
  page: web,
}) => {
  await web.setViewportSize({ width: 320, height: 720 });
  const desktop = await workspace.open("capabilities.ts", { TUKI_TEST_PROVIDER_ACP: "v2" });
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Run live checks");
  await message.press("Enter");
  const panels = [desktop, web].map((v) => v.getByRole("region", { name: "Background work" }));
  for (const panel of panels) {
    await expect(panel.getByText("Reviewing changes")).toBeVisible();
    await expect(panel.getByText(/Test \d+ passed/)).toBeVisible();
    await expect(panel.getByLabel("Elapsed time")).toHaveCount(2);
    await expect(panel.getByRole("button", { name: "Stop npm test" })).toBeInViewport();
    await panel.getByRole("button", { name: "npm test", exact: true }).click();
    await expect(panel.locator("pre")).toContainText(/Test \d+ passed/);
  }
  await message.evaluate((element) => {
    element.addEventListener("input", (event) =>
      requestAnimationFrame(() => performance.measure("live input", { start: event.timeStamp })),
    );
  });
  await message.pressSequentially("Keep typing", { delay: 40 });
  await expect
    .poll(() => desktop.evaluate(() => performance.getEntriesByName("live input").length))
    .toBe(11);
  const slowest = await desktop.evaluate(() =>
    Math.max(...performance.getEntriesByName("live input").map((entry) => entry.duration)),
  );
  console.log("Longest live command input to next frame", slowest, "ms");
  await panels[1]!.getByRole("button", { name: "Stop review" }).tap();
  for (const panel of panels) {
    await expect(panel.getByText("Background work (1)")).toBeVisible();
    const before = await panel.locator("pre").innerText();
    await expect
      .poll(() => panel.locator("pre").innerText(), { timeout: 1000 })
      .not.toEqual(before);
  }
  await expect(message).toHaveValue("Keep typing");
  await panels[0]!.getByRole("button", { name: "Stop npm test" }).click();
  for (const viewer of [desktop, web]) {
    await expect(viewer.getByRole("region", { name: "Background work" })).toHaveCount(0);
    await viewer.getByText("npm test", { exact: true }).click();
    await expect(viewer.locator(".tool")).toContainText("Test 1 passed");
  }
});
