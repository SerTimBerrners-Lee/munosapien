import { defineConfig } from "@playwright/test";

const baseURL = process.env.MUNO_TEST_URL || "http://127.0.0.1:3816";
if (!["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname))
  throw new Error("Run browser checks in a local sandbox");

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  timeout: 80000,
  expect: { timeout: 12000 },
  reporter: "line",
  use: {
    baseURL,
    channel: process.env.MUNO_CHROMIUM || "chrome",
    headless: true,
    viewport: { width: 1440, height: 940 },
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--enable-unsafe-swiftshader",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
      ],
    },
    screenshot: "only-on-failure",
  },
});
