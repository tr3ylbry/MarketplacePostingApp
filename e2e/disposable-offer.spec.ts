import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { browser } from "../scripts/offer-probe/browser";
import type { offerProbe } from "../scripts/offer-probe/workflow";

test.use({ trace: "off", serviceWorkers: "block" });
test("isolated offer form sends an exact same-origin confirmation in Chromium", async ({ page }) => {
  // Fulfil the entire document locally. Do not follow either OAuth flow.
  const origin = "https://127.0.0.1:3000";
  const home = origin + "/operator/offer";
  const fail = async (): Promise<never> => { throw Error("Unexpected operator action"); };
  const probe: ReturnType<typeof offerProbe> = {
    report: () => ({ phase: "ready", associated: false, publishedByOperator: false, retryAllowed: false, entries: [] }),
    start: fail, confirm: fail, callback: fail, halt: () => { throw Error("Unexpected stop"); },
  };
  const handle = browser(probe, async () => null, fail);
  const doc = await handle(new Request(home, { headers: { host: "127.0.0.1:3000" } }));
  const html = await doc.text();
  await page.route("**/*", async route => {
    const request = route.request();
    if (request.url() === home && request.method() === "GET") {
      return route.fulfill({ status: 200, headers: Object.fromEntries(doc.headers), body: html });
    }
    if (request.url() === home+"/login" && request.method() === "POST") return route.fulfill({ status: 200,body:"Done" });
    await route.abort();
  });
  await page.goto(home);
  const sent = page.waitForRequest(home+"/login");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  const request = await sent;
  expect(request.headers().origin).toBe(origin);
  // Interception runs before Chromium appends Fetch Metadata. Verify that
  // header on a separate loopback-only HTTP listener using the same document.
  let site: string | undefined;
  const server = createServer((req,res) => {
    if (req.method === "POST") {
      site = req.headers["sec-fetch-site"]?.toString();
      res.end("Done");
    } else res.writeHead(200,Object.fromEntries(doc.headers)).end(html);
  });
  try {
    await new Promise<void>((ready,fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", ready);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing test listener");
    const local = "http://127.0.0.1:" + address.port;
    await page.route(local+"/**", route => route.continue());
    await page.goto(local+"/operator/offer");
    await page.getByRole("button", { name: "Sign in with GitHub" }).click();
    await expect(page.getByText("Done")).toBeVisible();
    expect(site).toBe("same-origin");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  }
  expect(request.postData()).toMatch(/^confirmation=[a-f0-9]{64}$/);
});
