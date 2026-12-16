import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { button, finish, request, signUp } from "./fixtures";

async function openCheckout(page: Page, alias: string): Promise<void> {
  await button(page, /^Токио/).click();
  await page.locator(".provider").filter({ hasText: alias }).click();
  await button(page, /^Заказать за/).click();
}

async function goOnline(host: Page, name: string): Promise<void> {
  await signUp(host, name);
  await button(host, "Профиль").click();
  await button(host, "Исполнитель").click();
  await button(host, "Выйти на линию").click();
  await expect(button(host, "Выйти с линии")).toBeVisible();
}

test("потерянный ответ продления не добавляет вторую оплату, вопрос не меняет сцену", async ({ page }) => {
  await signUp(page, "Гость");
  await request(page, "Sapien 284");
  await button(page, "Начать сеанс").click();

  const scene = page.locator(".scene");
  const before = await scene.getAttribute("src");

  await button(page, "Уточните стоимость товара").click();
  await expect(page.locator(".messages")).toContainText("250 JPY");
  await expect(scene).toHaveAttribute("src", before!);
  await button(page, "Идите прямо").click();
  await expect(scene).not.toHaveAttribute("src", before!);

  const path = "/api/orders/" + page.url().split("/").at(-1);
  const keys: string[] = [];

  await page.route("**" + path + "/actions", async (route) => {
    const data = route.request().postDataJSON();

    if (data.action === "extend") {
      keys.push(data.request_key);

      if (keys.length === 1) {
        const response = await route.fetch();

        expect(response.ok()).toBe(true);
        await route.abort("failed");

        return;
      }
    }

    await route.continue();
  });

  await page.getByTitle("Продлить").click();
  await button(page, /^Продлить за/).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".call-info")).toContainText("45 мин");
  await expect(page.getByText("Нет связи с сервером")).toHaveCount(0);
  expect(await (await page.request.get(path)).json()).toMatchObject({
    duration: 2700,
    amount: 9_000_000_000,
  });
  expect(keys).toHaveLength(1);

  await page.getByTitle("Продлить").click();
  await button(page, /^Продлить за/).click();
  await expect(page.locator(".call-info")).toContainText("1 ч");
  expect(new Set(keys).size).toBe(2);
  await finish(page);
});

test("текст задания и демопоручение сохраняются при переключении и паузе", async ({ page }) => {
  await signUp(page, "Путешественник");
  await openCheckout(page, "Sapien 284");

  const task = page.getByLabel("Задача");

  await button(page, "Поручение").click();
  await expect(task).toHaveValue("Уточните стоимость товара");
  await task.fill("Покажите указанное место");
  await button(page, "С эфиром").click();
  await button(page, "Поручение").click();
  await expect(task).toHaveValue("Покажите указанное место");
  await button(page, /^Зарезервировать/).click();

  for (let i = 0; i < 2; i++) {
    await page.getByTitle("Пауза").click();
    await button(page, "Продолжить").click();
  }

  await expect(page.getByTitle("Пауза")).toBeVisible();
  await finish(page);
});

test("запоздалое движение не заменяет стоп, возобновить оплату может автор паузы", async ({
  browser,
  page,
  baseURL,
}) => {
  test.setTimeout(120000);

  const host = await browser.newPage({ baseURL, locale: "ru-RU", viewport: { width: 390, height: 844 } });
  const name = "Гид " + randomUUID().slice(-6);
  const spoken: string[] = [];
  const gate = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();

  await host.exposeFunction("recordSpeech", (text: string): void => {
    spoken.push(text);
  });
  await host.addInitScript(() => {
    const speaker = window as Window & { recordSpeech?: (message: string) => void };

    speechSynthesis.speak = (utterance: SpeechSynthesisUtterance): void => {
      speaker.recordSpeech?.(utterance.text);
    };
  });

  try {
    await goOnline(host, name);
    await signUp(page, "Турист");
    await openCheckout(page, name);
    await button(page, "Поручение").click();
    await button(page, /^Зарезервировать/).click();
    await button(host, "Новый заказ").click();
    await expect(host.locator(".call-info")).toContainText("Поручение");
    await expect(host.locator(".call-info")).toContainText("Доход после комиссии 10%");
    await expect(host.locator(".call-info")).toContainText("подключение за");
    await expect(host.locator(".waiting")).toContainText("Время на ответ");
    await expect(host.locator(".stamp")).toHaveCount(0);

    const offer = host.locator(".call-info h2 + b");
    const earnings = await offer.innerText();

    expect(earnings).toMatch(/^До .+ GRAM$/);
    await button(host, "Принять заказ").click();
    await expect(host.locator(".call-info")).toContainText("Подключиться до");
    await expect(offer).toHaveText(earnings);
    await button(host, "Я готов").click();

    const actions = "**/api/orders/*/actions";

    await page.route(actions, async (route) => {
      if (route.request().postDataJSON().code === "MOVE_FORWARD") {
        sent.resolve();
        await gate.promise;
      }

      await route.continue();
    });

    await button(page, "Идите прямо").click();
    await sent.promise;
    await button(page, "Остановитесь").click();
    await expect(host.locator(".messages")).toContainText("Остановитесь");
    gate.resolve();
    await expect(page.locator(".warning")).toContainText("Команда устарела");
    await expect(host.locator(".messages")).not.toContainText("Идите прямо");
    await expect.poll(() => spoken).toEqual(["Остановитесь"]);
    await page.unroute(actions);

    await page.getByTitle("Пауза").click();
    await expect(button(page, "Продолжить")).toBeVisible();
    await button(host, "Я готов").click();
    await expect(host.getByText("Ждём подтверждения заказчика")).toBeVisible();
    await expect(button(page, "Продолжить")).toBeVisible();
    await button(page, "Продолжить").click();
    await button(page, "Идите прямо").click();
    await expect(host.locator(".messages")).toContainText("Идите прямо");
    await finish(page);
  } finally {
    gate.resolve();
    await host.close();
  }
});

test("жалоба до подключения камеры не открывает оценку качества", async ({ browser, page, baseURL }) => {
  const host = await browser.newPage({ baseURL, locale: "ru-RU", viewport: { width: 390, height: 844 } });
  const name = "Экскурсовод " + randomUUID().slice(-6);

  try {
    await goOnline(host, name);
    await signUp(page, "Зритель");
    await request(page, name);
    await button(host, "Новый заказ").click();
    await expect(host.locator(".call-info")).toContainText("Эфир с камерой");
    await button(host, "Принять заказ").click();
    await expect(button(host, "Подключить камеру")).toBeVisible();
    await button(page, "Жалоба").click();
    await page.getByLabel("Что произошло?").fill("Не удалось подключиться к эфиру");
    await button(page, "Завершить и отправить жалобу").click();

    for (const participant of [page, host]) {
      await expect(participant.getByRole("heading", { name: "На рассмотрении" })).toBeVisible();
      await expect(button(participant, "Оценить сеанс")).toHaveCount(0);
    }

    expect(await (await page.request.get("/api/me")).json()).toMatchObject({
      balance: 100_000_000_000,
      held: 0,
    });
  } finally {
    await host.close();
  }
});
