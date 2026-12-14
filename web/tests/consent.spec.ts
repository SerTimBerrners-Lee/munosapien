import { test, expect } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { button, signUp } from "./fixtures";

test("агент получает только разрешённый доступ и теряет его после отзыва", async ({ page, baseURL }) => {
  const callback = "http://127.0.0.1:49182/return";
  const resource = baseURL + "/mcp";
  const agent = await page.request.post("/oauth/register", {
    data: { client_name: "Путеводитель", redirect_uris: [callback] },
  });
  expect(agent.ok()).toBe(true);
  const { client_id }: { client_id: string } = await agent.json();
  const verifier = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(12).toString("hex");
  const query = new URLSearchParams({
    client_id,
    state,
    resource,
    scope: "read order commands",
    response_type: "code",
    code_challenge: hash,
    code_challenge_method: "S256",
    redirect_uri: callback,
  });

  await signUp(page, "Майя");
  await page.route(callback + "**", (route) => route.fulfill({ status: 200, body: "ok" }));
  await page.goto("/oauth/authorize?" + query);
  await expect(page.getByRole("dialog")).toContainText("Путеводитель");
  await expect(page.getByRole("dialog")).toContainText("Создание заказов");
  await page.getByLabel("Общий лимит, GRAM").fill("3.25");
  await button(page, "Разрешить").click();
  await page.waitForURL(callback + "**");
  const params = new URL(page.url()).searchParams;
  expect(params.get("state")).toBe(state);
  const code = params.get("code");
  if (!code) throw new Error("Нет кода авторизации");

  const auth = await page.request.post("/oauth/token", {
    form: {
      code,
      client_id,
      resource,
      grant_type: "authorization_code",
      redirect_uri: callback,
      code_verifier: verifier,
    },
  });
  expect(auth.ok()).toBe(true);
  const body: { access_token: string; scope: string } = await auth.json();
  expect(body.scope).toBe("read order commands");
  const options = {
    headers: { Authorization: "Bearer " + body.access_token, Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_limits", arguments: {} } },
  };
  const call = await page.request.post("/mcp", options);
  expect(call.ok()).toBe(true);
  expect(await call.json()).toMatchObject({
    result: { structuredContent: { remaining: 3250000000, scopes: ["read", "order", "commands"] } },
  });
  await page.goto("/#agents");
  await expect(page.locator(".offer")).toContainText("Путеводитель");
  await button(page, "Отозвать доступ").click();
  await button(page, "Отозвать").click();
  await expect(page.locator(".offer")).toHaveCount(0);
  expect((await page.request.post("/mcp", options)).status()).toBe(401);
});
