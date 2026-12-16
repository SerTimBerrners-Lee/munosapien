import { test, expect, type Page } from "@playwright/test";

async function capture(page: Page, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: `../.local/${name}.png`, animations: "disabled" });
}

test("города, выбор на карте и адаптивный список", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("requestfailed", (req) => {
    if (req.failure()?.errorText !== "net::ERR_ABORTED")
      console.log("request", req.url(), req.failure()?.errorText);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(msg.text().slice(0, 240));
  });
  await page.goto("/app/");
  await expect(page.getByRole("heading", { name: "Сейчас популярно" })).toBeVisible();
  await page.locator(".map-view .person").first().waitFor({ timeout: 20000 });
  await page.locator('.map-view[aria-busy="false"]').first().waitFor({ timeout: 20000 });
  await capture(page, "desktop");
  await page.getByRole("button", { name: /^Токио/ }).click();
  await expect(page.locator(".provider").first()).toBeVisible();
  await page.waitForTimeout(800);
  await capture(page, "providers");
  await page.getByRole("button", { name: "Назад" }).last().click();
  await page.getByRole("textbox", { name: "Куда отправимся?" }).fill("Италия");
  await expect(page.locator(".city")).toHaveCount(1);
  await page.getByRole("button", { name: "Очистить" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "mobile");
  await page.getByRole("button", { name: /^Токио/ }).click();
  await expect(page.locator(".provider").first()).toBeVisible();
  await page.waitForTimeout(800);
  await capture(page, "mobile-choice");
  await expect(page.locator(".person").first()).toBeVisible();
  expect(problems).toEqual([]);
});
