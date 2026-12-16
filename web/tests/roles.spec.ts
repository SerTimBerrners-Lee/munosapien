import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { button, signUp } from "./fixtures";

async function credentials(page: Page, account: "demo" | "host" | "admin"): Promise<void> {
  await page.goto("/app/");
  await button(page, "Войти").click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Электронная почта").fill(account + "@muno.test");
  await form.getByLabel("Пароль").fill("Tokyo-284-local!");
  await form.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(button(page, "Открыть профиль")).toBeVisible();
  const me = await page.request.get("/api/me");
  expect(await me.json()).toMatchObject({
    email: account + "@muno.test",
    admin: account === "admin",
    sandbox: true,
  });
}

test("вход по почте и паролю для трёх ролей", async ({ page }) => {
  for (const role of ["demo", "host", "admin"] as const) {
    await credentials(page, role);
    await button(page, "Профиль").click();
    await button(page, "Заказчик").click();
    await expect(button(page, /Модерация/)).toHaveCount(role === "admin" ? 1 : 0);
    await button(page, "Выйти").click();
    await expect(button(page, "Войти")).toBeVisible();
  }
});

test("заявка на точке, встречные жалобы и один полный возврат после разбора", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120000);

  const seller = await browser.newContext({ baseURL, locale: "ru-RU" });
  const staff = await browser.newContext({ baseURL, locale: "ru-RU" });
  const provider = await seller.newPage();
  const admin = await staff.newPage();
  const name = "Заказчик " + randomUUID().slice(-6);
  const guide = "Проводник " + randomUUID().slice(-6);

  try {
    await signUp(provider, guide);
    await button(provider, "Профиль").click();
    await button(provider, "Исполнитель").click();
    await button(provider, /Место.*Токио/).click();
    await provider.getByLabel("Ставка, GRAM/ч").fill("10");
    await button(provider, "Сохранить").click();
    await button(provider, "Выйти на линию").click();
    await expect(button(provider, "Выйти с линии")).toBeVisible();
    await signUp(page, name);
    await button(page, /^Токио/).click();
    await button(page, "Оставить заявку на точке").click();
    await button(page, "Поручение").click();
    await page.getByLabel("Максимальная сумма, GRAM").fill("15");
    await button(page, /^Зарезервировать/).click();
    await expect(page).toHaveURL(/#order\//);
    await button(provider, /^Заказы(?:\s*\d+)?$/).click();
    const offer = provider.locator(".offer").filter({ hasText: name });
    await expect(offer).toContainText("5 GRAM");
    await offer.getByRole("button", { name: "Принять" }).click();
    await button(provider, "Я готов").click();
    await expect(button(provider, "Жалоба")).toBeVisible();

    const id = page.url().split("/").at(-1);
    const path = "/api/orders/" + id;

    await expect
      .poll(async (): Promise<number> => {
        const order = await (await page.request.get(path)).json();

        return Date.parse(order.server_time) - Date.parse(order.timer_start);
      })
      .toBeGreaterThan(1000);

    await button(provider, "Жалоба").click();
    await expect(provider.getByLabel("Что произошло?")).toBeVisible();
    await provider.getByLabel("Что произошло?").fill("Задание требует нарушить правила объекта");
    await button(provider, "Завершить и отправить жалобу").click();
    await expect(provider.getByText("Жалоба принята")).toBeVisible();
    await button(page, "Сообщить о проблеме").click();
    await page.getByRole("dialog").getByRole("combobox", { name: "Причина" }).selectOption("quality");
    await page.getByLabel("Что произошло?").fill("Не удалось узнать цену");
    await button(page, "Отправить жалобу").click();
    await expect(page.getByText("Жалоба принята")).toBeVisible();

    const order = await (await page.request.get(path)).json();

    expect(order).toMatchObject({
      status: "disputed",
      reserved: 15_000_000_000,
      amount: 5_000_000_000,
    });
    expect(order.final_cost).toBeGreaterThan(0);
    expect((await page.request.get("/api/admin")).status()).toBe(403);
    await credentials(admin, "admin");
    await button(admin, "Профиль").click();
    await button(admin, /Модерация/).click();
    await button(admin, new RegExp(guide)).click();

    const amount = admin.getByLabel("Сумма услуги до комиссии, GRAM");
    const apply = button(admin, "Применить решение");
    const decision = admin.getByLabel("Решение", { exact: true });
    const dialog = admin.getByRole("dialog");

    await expect(dialog).toContainText("Задание требует нарушить правила объекта");
    await expect(dialog.locator("h3")).toContainText("Качество услуги");
    await expect(amount).toHaveCount(0);
    await expect(apply).toHaveCount(0);
    await decision.fill("Исполнитель вправе отказаться");
    await Promise.all([
      admin.waitForResponse("**/api/admin"),
      button(admin, "Сохранить без расчёта").click(),
    ]);
    await expect(dialog).toHaveCount(0);
    expect(await (await page.request.get(path)).json()).toMatchObject({ status: "disputed" });
    expect(await (await page.request.get("/api/me")).json()).toMatchObject({ held: order.final_cost });
    await button(admin, new RegExp(name)).click();
    await expect(dialog).toContainText("Исполнитель вправе отказаться");
    await expect(dialog).toContainText("Жалоба отклонена");
    await admin.getByLabel("Нарушение подтверждено").check();
    await decision.fill("Поручение остановлено по правилам объекта");

    for (const invalid of ["1.5 GRAM", "-1", "1,2,3", "1 5", "", "0.0000000001"]) {
      await amount.fill(invalid);
      await expect(apply).toBeDisabled();
    }

    for (const valid of ["0.001", "0,001"]) {
      await amount.fill(valid);
      await expect(apply).toBeEnabled();
      await expect(dialog).toContainText("0,0009 GRAM");
      await expect(dialog).toContainText("0,0001 GRAM");
    }

    await amount.fill("0");
    await expect(apply).toBeDisabled();
    await admin.getByLabel("Подтверждаю полный возврат").check();
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(dialog).toHaveCount(0);
    await expect(provider.getByText("Поручение остановлено по правилам объекта")).toBeVisible();
    await expect(page.getByText("15 GRAM", { exact: true })).toHaveCount(2);
    expect(await (await page.request.get("/api/me")).json()).toMatchObject({
      balance: 100_000_000_000,
      held: 0,
    });
    await button(page, "На главную").click();
    await button(page, "Профиль").click();
    await button(page, "Подробнее о рейтинге").click();
    await expect(page.getByRole("dialog")).toContainText("Подтверждённые жалобы1");
    await expect(page.getByRole("dialog")).toContainText("4.80 / 5");
    expect((await provider.request.post("/api/provider/offline", { data: {} })).ok()).toBe(true);
  } finally {
    await seller.close();
    await staff.close();
  }
});
