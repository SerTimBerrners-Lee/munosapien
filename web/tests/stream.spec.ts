import { test, expect } from "@playwright/test";
import { login, button, finish, signUp, request } from "./fixtures";
import { randomUUID } from "node:crypto";

test("два клиента, проверка камеры, видео, ответ с причиной и снимок", async ({ page, browser, baseURL }) => {
  test.setTimeout(145000);
  const ctx = await browser.newContext({
    baseURL,
    locale: "ru-RU",
    permissions: ["camera", "geolocation"],
    geolocation: { latitude: 35.65945, longitude: 139.7005 },
  });
  const host = await ctx.newPage();
  const nickname = "Local " + randomUUID().slice(-8);
  for (const p of [page, host]) {
    p.on("pageerror", (err) => console.log(p === host ? "host" : "customer", err.message));
    p.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning")
        console.log(p === host ? "host" : "customer", msg.text().slice(0, 200));
    });
    p.on("response", (response) => {
      if (response.url().includes("/api/") && response.status() >= 400 && response.status() !== 401)
        console.log(p === host ? "host" : "customer", response.status(), response.url());
    });
  }
  try {
    await signUp(host, nickname);
    await button(host, "Профиль").click();
    await button(host, "Исполнитель").click();
    await button(host, /Проверка камеры/).click();
    await button(host, "Начать проверку").click();
    await expect(button(host, "Проверить ещё раз")).toBeVisible({ timeout: 25000 });
    await host.screenshot({ path: "../.local/diagnostic.png" });
    await button(host, "Закрыть").click();
    await button(host, "Выйти на линию").click();
    await expect(button(host, "Выйти с линии")).toBeVisible();
    await host.screenshot({ path: "../.local/host.png" });
    await signUp(page, "Viewer");
    await request(page, nickname);
    await button(host, "Новый заказ").click();
    await button(host, "Принять заказ").click();
    await button(host, "Подключить камеру").click();
    await expect(button(page, "Начать сеанс")).toBeEnabled({ timeout: 42000 });
    await button(page, "Начать сеанс").click();
    await button(page, "Идите прямо").click();
    await expect(host.locator(".messages")).toContainText("Идите прямо");
    await button(host, "Не могу выполнить").click();
    await button(host, /Проход закрыт/).click();
    await expect(page.locator(".messages")).toContainText("Проход закрыт");
    await ctx.setGeolocation({ latitude: 35.65945, longitude: 139.7005, accuracy: 10 });
    await button(host, "Поделиться позицией").click();
    await expect(page.locator(".call-info")).toContainText("На месте");
    await page.screenshot({ path: "../.local/video.png" });
    await button(host, "Скрыть геопозицию").click();
    await expect(page.locator(".call-info")).not.toContainText("На месте");
    const id = page.url().split("/").at(-1);
    const late = await host.request.post("/api/orders/" + id + "/progress", {
      data: {
        lat: 35.65945,
        lon: 139.7005,
        accuracy: 10,
        location_version: 0,
      },
    });
    expect(late.status()).toBe(409);
    await button(page, "Снимок").click();
    await button(host, "Запрошен снимок").click();
    await button(host, "Отправить кадр").click();
    await button(page, "Открыть снимок").click();
    await expect
      .poll(() => page.locator("dialog img").evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
    await button(page, "Закрыть").click();
    await finish(page);
    await expect(host.getByText("Вознаграждение")).toBeVisible();
  } finally {
    await host.screenshot({ path: "../.local/stream-host-last.png" }).catch(() => {});
    await page.screenshot({ path: "../.local/stream-view-last.png" }).catch(() => {});
    await ctx.close();
  }
});
