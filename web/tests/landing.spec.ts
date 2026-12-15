import { expect, test, type Page } from "@playwright/test";
import { button } from "./fixtures";

test.use({ reducedMotion: "reduce" });

async function visit(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Весь мир/ })).toBeVisible();
  await expect(page.locator(".scene-location time")).toHaveText(/^\d\d:\d\d$/);
}

test("лендинг и демо доступны без входа, оплаты и обращения к камере", async ({ page }) => {
  const calls: string[] = [];
  const errors: string[] = [];
  const photos: string[] = [];

  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const url = new URL(r.url());

    if (url.pathname.endsWith(".webp")) photos.push(url.pathname);
    if (/^\/(?:api|mcp|oauth)\b/.test(url.pathname)) calls.push(url.pathname);
  });

  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = (): Promise<MediaStream> => {
      throw new Error("Неожиданный запрос камеры");
    };
  });

  await visit(page);
  await expect(page).toHaveTitle(/Munosapien/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    /\/landing\/tokyo\.webp$/,
  );
  await expect(page.locator(".panorama img[aria-hidden=false]")).toHaveAttribute(
    "src",
    "/landing/tokyo.webp",
  );
  expect(photos).toEqual(["/landing/tokyo.webp"]);

  await button(page, "Предыдущий город").click();
  await expect(page.locator(".scene-location")).toContainText("Париж, Франция");
  await expect(page.locator(".panorama img[aria-hidden=false]")).toHaveAttribute(
    "src",
    "/landing/paris.webp",
  );
  await button(page, "Следующий город").click();
  await expect(page.locator(".scene-location a")).toHaveAttribute("href", "/app/?city=tokyo");
  await page.getByRole("link", { name: "Попробовать демо" }).click();
  await expect(page).toHaveURL(/#demo$/);
  await expect(button(page, "Свернуть налево")).toBeInViewport({ ratio: 1 });
  const currentFrame = page.locator(".trial-photos img[aria-hidden=false]");

  await expect(currentFrame).toHaveAttribute("src", "/cities/tokyo.webp");
  await expect(currentFrame).toHaveJSProperty("complete", true);
  await expect(currentFrame).not.toHaveJSProperty("naturalWidth", 0);

  await button(page, "Свернуть налево").click();
  await expect(page.locator(".trial-result")).toContainText("左に曲がってください");
  await button(page, "Подойти к витрине").click();
  await expect(currentFrame).toHaveAttribute("src", "/landing/taiyaki.webp");
  await expect(currentFrame).not.toHaveJSProperty("naturalWidth", 0);
  await button(page, "На шаг назад").click();
  await expect(currentFrame).toHaveAttribute("src", "/cities/tokyo-c.webp");
  await expect(currentFrame).not.toHaveJSProperty("naturalWidth", 0);
  await button(page, "Подойти к витрине").click();
  await button(page, "Узнать цену").click();
  await expect(page.locator(".trial-result")).toContainText("250 JPY");
  await expect(page.locator(".trial-result")).toContainText("値段を聞いてください");
  await expect(page.getByRole("link", { name: "Открыть Токио на карте" })).toHaveAttribute(
    "href",
    "/app/?city=tokyo",
  );
  await button(page, "Повторить").click();
  await expect(page.locator(".trial-result")).toContainText("Заглянем в переулок?");
  expect(calls).toEqual([]);
  expect(errors).toEqual([]);
});

test("выбранный на лендинге город открывается на карте без авторизации", async ({ page }) => {
  await visit(page);
  await button(page, "Следующий город").click();
  await page.getByRole("link", { name: "Стамбул, Турция" }).click();
  await expect(page.getByRole("heading", { name: "Галата, Стамбул" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".provider").first()).toBeVisible();
  await expect(page).toHaveURL(/\/app\/$/);
  await button(page, "Назад").last().click();
  await expect(page.getByRole("heading", { name: "Сейчас популярно" })).toBeVisible();

  await visit(page);
  await expect(page.locator(".place")).toHaveCount(8);
  await expect(button(page, "Предыдущие города")).toBeDisabled();
  await button(page, "Следующие города").click();
  await expect(button(page, "Следующие города")).toBeDisabled();
  await expect(page.locator(".place").last()).toBeInViewport({ ratio: 0.95 });
  await button(page, "Предыдущие города").click();
  await expect(button(page, "Предыдущие города")).toBeDisabled();
  await page.locator(".place").filter({ hasText: "Париж" }).click();
  await expect(page.getByRole("heading", { name: "Марсово поле, Париж" })).toBeVisible();

  await page.goto("/app/?city=unknown");
  await expect(page.getByRole("heading", { name: "Сейчас популярно" })).toBeVisible();
});

test("расчёт ставки учитывает длительность, комиссию и границы допустимых сумм", async ({ page }) => {
  await visit(page);
  const input = page.getByRole("textbox", { name: "Ставка в час, GRAM" });
  const result = page.locator(".estimate");
  await expect(result).toContainText("5,4 GRAM");
  await input.fill("7,25");
  await button(page, "15 мин").click();
  await expect(result).toContainText("0,18125 GRAM");
  await expect(result).toContainText("1,63125 GRAM");
  await button(page, "2 ч").click();
  await expect(result).toContainText("13,05 GRAM");

  for (const amount of ["", "-3", "1000.000000001", "0.009", "1e2"]) {
    await input.fill(amount);
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(result.getByRole("alert")).toBeVisible();
    await expect(result).not.toContainText("Вы получите");
  }

  await input.fill("0.010000001");
  await button(page, "15 мин").click();
  await expect(result).toContainText("0,002250001 GRAM");
  await input.fill("1000");
  await expect(result).toContainText("225 GRAM");
  await expect(result.getByRole("alert")).toHaveCount(0);
});

test("переход исполнителя, доступ агента и прежняя ссылка из мобильного кошелька", async ({ page }) => {
  await visit(page);
  await page.locator("#host").getByRole("link", { name: "Стать исполнителем" }).click();
  await expect(page).toHaveURL(/\/app\/#provider$/);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Исполнитель", exact: true }).click();
  await expect(button(page, "Исполнитель")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "Выйти на линию")).toBeVisible();
  await button(page, "Заказчик").click();
  await button(page, /О проекте Munosapien/).click();
  await expect(page.getByRole("heading", { name: /Весь мир/ })).toBeVisible();
  await page.getByRole("link", { name: "Настроить доступ" }).click();
  await expect(page).toHaveURL(/\/app\/#agents$/);
  await expect(button(page, "Подключить агента")).toBeVisible();
  await page.goto("/#wallet");
  await expect(page).toHaveURL(/\/app\/#wallet$/);
  await expect(page.getByRole("heading", { name: "Кошелёк" })).toBeVisible();
  await page.goto("/#/orders");
  await expect(page).toHaveURL(/\/app\/#\/orders$/);
  await expect(page.getByRole("heading", { name: "Заказы", exact: true })).toBeVisible();
});

test("на телефоне меню закрывается, демо видно сразу, вопросы раскрываются с клавиатуры", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page);
  const open = button(page, "Открыть меню");
  await open.click();
  const links = page.getByRole("navigation", { name: "О проекте" });
  await expect(links).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(links).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await links.getByRole("link", { name: "Вопросы" }).click();
  await expect(links).toBeHidden();
  const summary = page.locator("summary").filter({ hasText: "Сколько стоит" });
  await summary.press("Enter");
  await expect(page.locator("details[open]")).toContainText("10%");
  await summary.press("Space");
  await expect(page.locator("details[open]")).toHaveCount(0);
  await page.getByRole("link", { name: "Наверх" }).click();
  await page.getByRole("link", { name: "Попробовать демо" }).click();
  await expect(button(page, "Свернуть налево")).toBeInViewport({ ratio: 1 });
  await button(page, "Свернуть налево").click();
  await button(page, "Подойти к витрине").click();
  await button(page, "Узнать цену").click();
  await expect(button(page, "Повторить")).toBeInViewport({ ratio: 1 });

  for (const width of [320, 360, 390, 620, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => {
      const blocks = document.querySelectorAll<HTMLElement>(
        ".nav-line, .lead-copy, .lead-actions, .scene-bar, .how-copy, .trial, .trial-controls, .host-copy, .ai-content, .questions, .foot-line",
      );

      return [...blocks].filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.className);
    });
    expect(overflow, `Ширина ${width}px`).toEqual([]);
  }
});

test("без JavaScript видны описание, справка и ссылки для входа в приложение", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();

  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Весь мир/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Открыть приложение", exact: true })).toHaveAttribute(
      "href",
      "/app/",
    );
    await expect(page.locator(".place")).toHaveCount(8);
    await expect(page.locator(".place img")).toHaveCount(8);
    await expect(page.locator(".trial-photos img[aria-hidden=false]")).toHaveAttribute(
      "src",
      "/cities/tokyo.webp",
    );
    await expect(button(page, "Следующий город")).toBeHidden();
    await expect(page.locator(".income-settings")).toBeHidden();
    await page.locator("summary").first().click();
    await expect(page.locator("details[open] p")).toBeVisible();
  } finally {
    await context.close();
  }
});
