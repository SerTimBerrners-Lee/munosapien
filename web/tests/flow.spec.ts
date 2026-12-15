import { test, expect } from "@playwright/test";
import { login, button, finish, signUp, request } from "./fixtures";

test("вход, заказ, безопасные команды, пауза, продление и оплата", async ({ page }) => {
  await login(page);
  await request(page, "Sapien 284");
  await button(page, "Начать сеанс").click();
  await button(page, "Идите прямо").click();
  await expect(page.locator(".messages")).toContainText("Готово");
  const text = page.getByRole("textbox", { name: "Сообщение" });
  await text.fill("почему стоим?");
  await text.press("Enter");
  await expect(page.locator(".messages")).toContainText("Проход закрыт");
  await text.fill("следи за незнакомцем");
  await text.press("Enter");
  await expect(page.locator(".warning")).toContainText("Запрос отклонён");
  await text.fill("");
  await page.getByTitle("Пауза").click();
  await button(page, "Продолжить").click();
  await page.getByTitle("Продлить").click();
  await button(page, /^Продлить за/).click();
  await expect(page.locator(".call-info")).toContainText("45 мин");
  await page.screenshot({ path: "../.local/session.png" });
  await finish(page);
  await button(page, "На главную").click();
  await button(page, "Кошелёк").click();
  await expect(page.locator(".balance")).toContainText("В резерве0 GRAM");
  await expect(page.locator(".paper")).toContainText("Возврат");
});

test("создание и отзыв ограниченного ключа агента", async ({ page }) => {
  await login(page);
  await button(page, "Профиль").click();
  await button(page, /Доступ ИИ/).click();
  await button(page, "Подключить агента").click();
  await page.getByLabel("Название").fill("Тест");
  await page.getByLabel("Лимит, GRAM").fill("3");
  await page.getByLabel("Создание заказов").check();
  await button(page, "Создать ключ").click();
  await expect(page.getByRole("dialog").locator("code")).toHaveText(/^ms_/);
  await button(page, "Готово").click();
  const first = page.locator(".offer").first();
  await expect(first).toContainText("из 3 GRAM");
  await first.getByRole("button", { name: "Отозвать доступ" }).click();
  await button(page, "Отозвать").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
