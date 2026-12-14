import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { button, signUp } from "./fixtures";

async function observe(host: Page): Promise<void> {
  await host.locator(".messages").evaluate((box) => {
    const observer = new MutationObserver(() => {
      const latest = box.lastElementChild;
      if (!latest || latest.hasAttribute("data-displayed")) return;
      latest.setAttribute("data-displayed", String(performance.timeOrigin + performance.now()));
    });
    observer.observe(box, { childList: true });
  });
}

async function duration(page: Page, host: Page, source: string, target: string): Promise<number> {
  const trigger = button(page, source);
  await expect(trigger).toBeEnabled();
  const start = await trigger.evaluate((button: HTMLButtonElement) => {
    const began = performance.timeOrigin + performance.now();
    button.click();
    return began;
  });
  const rendered = host.locator(".messages > [data-displayed]").last();
  await expect(rendered).toContainText(target, { timeout: 4900 });
  const end = Number(await rendered.getAttribute("data-displayed"));
  expect(end).toBeGreaterThanOrEqual(start);

  return end - start;
}

test("две сессии, перевод команд на японский, ответ о маршруте и цене", async ({
  page,
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, locale: "ru-RU" });
  const host = await context.newPage();
  const alias = "Aki " + randomUUID().slice(-5);
  try {
    await signUp(host, alias);
    await button(host, "Профиль").click();
    await button(host, /Язык команд/).click();
    await host.getByLabel("Язык команд").selectOption("ja");
    await button(host, "Сохранить").click();
    await button(host, "Исполнитель").click();
    await button(host, "Выйти на линию").click();
    await expect(button(host, "Выйти с линии")).toBeVisible();
    await signUp(page, "Михаил");
    await button(page, /^Токио/).click();
    await page.locator(".provider").filter({ hasText: alias }).click();
    await button(page, /^Заказать за/).click();
    await button(page, "Поручение").click();
    await button(page, /^Зарезервировать/).click();
    await button(host, "Новый заказ").click();
    await button(host, "Принять заказ").click();
    await button(host, "Я готов").click();
    await expect(button(page, "Идите прямо")).toBeEnabled();
    await expect(button(host, "迂回しています")).toBeAttached();
    await observe(host);

    const samples: number[] = [];
    for (let cycle = 0; cycle < 4; cycle++) {
      samples.push(await duration(page, host, "Идите прямо", "まっすぐ進んでください"));
      samples.push(await duration(page, host, "Поверните налево", "左に曲がってください"));
      samples.push(await duration(page, host, "Вернитесь немного назад", "少し戻ってください"));
      samples.push(await duration(page, host, "Поверните направо", "右に曲がってください"));
      samples.push(await duration(page, host, "Остановитесь", "止まってください"));
    }
    samples.sort((a, b) => a - b);
    console.log(
      "RU -> JA",
      samples.length,
      "local click to DOM (ms), p50",
      Math.round(samples[9]),
      "p95",
      Math.round(samples[18]),
      "max",
      Math.round(samples[19]),
    );
    const text = page.getByRole("textbox", { name: "Сообщение" });
    await text.fill("почему сбился с курса?");
    await text.press("Enter");
    await expect(host.locator(".messages")).toContainText("ルートに何か変更がありましたか？");
    await button(host, "迂回しています").click();
    await expect(page.locator(".messages")).toContainText("Иду в обход");
    const reply = host.getByRole("textbox", { name: "Сообщение" });
    await reply.fill("2700 JPY");
    await reply.press("Enter");
    await expect(page.locator(".messages")).toContainText("Цена товара 2700 JPY");
    await button(page, "Завершить").click();
    await button(page, "Завершить сеанс").click();
    await button(page, "Подтвердить оплату").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect((await host.request.post("/api/provider/offline", { data: {} })).ok()).toBe(true);
  } finally {
    await context.close();
  }
});
