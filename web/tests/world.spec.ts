import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { button, signUp } from "./fixtures";

test("поиск, профиль и заказ вне популярных направлений", async ({ page, browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL, locale: "ru-RU" });
  const host = await hostContext.newPage();
  const alias = "Москва " + randomUUID().slice(-6);

  try {
    await signUp(host, alias);
    await button(host, "Профиль").click();
    await button(host, "Исполнитель").click();
    await button(host, /Место.*Токио/).click();
    await host.getByLabel("Город", { exact: true }).fill("Moscow");
    await button(host, "Москва, Россия").first().click();
    await expect(host.getByRole("dialog")).toContainText("Europe/Moscow");
    await host.getByLabel("Ставка, GRAM/ч").fill("5.75");
    await button(host, "Сохранить").click();
    await expect(button(host, /Место.*Москва/)).toBeVisible();
    await expect(host.locator(".suggest")).toContainText("Россия");
    await button(host, "Выйти на линию").click();
    await expect(button(host, "Выйти с линии")).toBeVisible();
    await signUp(page, "Мира");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel("Куда отправимся?").fill("Москва");
    await button(page, "Москва, Россия").first().click();
    await page.locator(".provider").filter({ hasText: alias }).click();
    await expect(page.locator(".provider").filter({ hasText: alias })).toContainText("5,75 GRAM/ч");
    await button(page, /^Заказать за/).click();
    await button(page, "Поручение").click();
    await button(page, /^Зарезервировать/).click();
    await expect(page).toHaveURL(/#order\//);
    await button(host, "Новый заказ").click();
    await expect(host.getByText("Москва, Россия").first()).toBeVisible();
    await button(host, "Принять заказ").click();
    await expect(button(host, "Я готов")).toBeVisible();
    await expect(page.getByText("Ждём готовности исполнителя")).toBeVisible();
    await expect(page.getByText("Уточните стоимость товара").first()).toBeVisible();
    const id = page.url().split("/").at(-1);
    const order = await page.request.get("/api/orders/" + id);
    expect(await order.json()).toMatchObject({
      city: "gn-524901",
      amount: 2_875_000_000,
      status: "accepted",
    });
    expect(
      (
        await page.request.post("/api/orders/" + id + "/actions", {
          data: { action: "cancel", request_key: randomUUID() },
        })
      ).ok(),
    ).toBe(true);
    expect((await host.request.post("/api/provider/offline", { data: {} })).ok()).toBe(true);
  } finally {
    await hostContext.close();
  }
});
