import { expect, test, type Page } from "@playwright/test";

import { button, signUp } from "./fixtures";

async function diagnostic(page: Page): Promise<void> {
  await signUp(page, "Маска");
  await button(page, "Профиль").click();
  await button(page, "Исполнитель").click();
  await button(page, /Проверка камеры/).click();
  await button(page, "Начать проверку").click();
}

test("при недоступной модели камера остаётся выключенной", async ({ page }) => {
  await page.route("**/models/face.tflite", (route) => route.abort());
  await diagnostic(page);
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Недоступна защита лиц");
  expect(await page.locator("video.preview").evaluate((el: HTMLVideoElement) => el.srcObject === null)).toBe(
    true,
  );
});

test("защита лица в ближнем и дальнем планах меняет только области масок", async ({ page }) => {
  await page.route("**/test-face.jpg", (route) =>
    route.fulfill({ path: "tests/fixtures/portrait.jpg", contentType: "image/jpeg" }),
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async (): Promise<MediaStream> => {
        const example = new Image();
        example.src = "/test-face.jpg";
        await example.decode();
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext("2d")!;
        const input = canvas.captureStream(20);
        const render = (): void => {
          if (!input.active) return;
          ctx.fillStyle = "#a5a5a5";
          ctx.fillRect(0, 0, 1280, 720);
          ctx.drawImage(example, 0, 40, 640, 640);
          ctx.drawImage(example, 875, 210, 220, 220);
          requestAnimationFrame(render);
        };
        render();

        return input;
      },
    });
  });
  await diagnostic(page);
  const preview = page.locator("video.preview");
  await expect(preview).toHaveJSProperty("videoWidth", 1280);
  const edges = await preview.evaluate(async (video: HTMLVideoElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d")!;
    await new Promise<void>((resolve) => video.requestVideoFrameCallback(() => resolve()));
    ctx.drawImage(video, 0, 0);
    function detail(x: number, y: number, width: number, height: number): number {
      const data = ctx.getImageData(x, y, width, height).data;
      let total = 0;
      for (let j = 1; j < height; j++)
        for (let i = 1; i < width; i++) {
          const c = (j * width + i) * 4 + 1;
          total += Math.abs(data[c] - data[c - 4]) + Math.abs(data[c] - data[c - 4 * width]);
        }

      return total / ((width - 1) * (height - 1));
    }

    return {
      foreground: detail(215, 290, 156, 120),
      background: detail(949, 296, 52, 40),
      coat: detail(70, 565, 155, 90),
    };
  });
  console.log("Contrast", edges);
  await preview.screenshot({ path: "../.local/masked.png" });
  expect(edges.coat).toBeGreaterThan(2);
  expect(edges.foreground).toBeLessThan(3);
  expect(edges.background).toBeLessThan(3);
  await button(page, "Закрыть").click();
});
