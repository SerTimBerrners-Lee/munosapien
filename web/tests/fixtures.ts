import { expect, type Page, type Locator } from "@playwright/test";
import { randomUUID } from "node:crypto";

export function button(page: Page, name: string | RegExp): Locator {
  return page.getByRole("button", { name, exact: typeof name === "string" });
}

export async function login(page: Page, role = "Заказчик"): Promise<void> {
  await page.goto("/app/");
  await button(page, "Войти").click();
  await button(page, role).click();
  await expect(button(page, "Открыть профиль")).toBeVisible();
}

export async function signUp(page: Page, name: string): Promise<void> {
  await page.goto("/app/");
  await button(page, "Войти").click();
  await button(page, "Создать аккаунт").click();
  await page.getByLabel("Псевдоним").fill(name);
  await page.getByLabel("Электронная почта").fill(randomUUID() + "@muno.test");
  await page.getByLabel("Пароль").fill(randomUUID());
  await button(page, "Зарегистрироваться").click();
  await expect(button(page, "Открыть профиль")).toBeVisible();
}

export async function request(page: Page, nickname: string): Promise<void> {
  await button(page, /^Токио/).click();
  await page.locator(".provider").filter({ hasText: nickname }).click();
  await button(page, /^Заказать за/).click();
  await button(page, /^Зарезервировать/).click();
  await expect(page).toHaveURL(/#order\//);
}

export async function finish(page: Page): Promise<void> {
  await button(page, "Завершить").click();
  await button(page, "Завершить сеанс").click();
  await button(page, "Подтвердить оплату").click();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  for (const stars of await modal.locator(".stars").all())
    await stars.getByRole("button", { name: "5" }).click();
  await button(page, "Отправить оценку").click();
  await expect(page.getByText("Оценка отправлена")).toBeVisible();
}
