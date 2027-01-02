import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { type Page, type ElectronApplication, expect } from "@playwright/test";

export async function browserFlow(page: Page, app: ElectronApplication) {
  const requests: (string | undefined)[] = [];
  const fixture = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/slow") return; // Held open until the user presses Stop.
    const name = req.url === "/one" ? "First page" : "Second page";
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<title>${name}</title><p>Searchable word. Searchable again.</p>
      <a href="/two" target="_blank">Next</a>`);
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const origin = "http://127.0.0.1:" + (fixture.address() as import("node:net").AddressInfo).port;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const address = page.getByLabel("Browser address");
  const visit = async (path: string) => {
    await address.fill(origin + path);
    await address.press("Enter");
  };
  const guest = () =>
    app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((child) =>
        child.getVisible(),
      );
      if (!(view instanceof WebContentsView)) return;
      return view.webContents.executeJavaScript(
        "typeof window.tuki + ' ' + typeof require + ' ' + document.body.innerText",
      );
    });

  try {
    await page.keyboard.press("Control+t");
    await visit("/one");
    await expect(page.getByRole("tab", { name: "First page", exact: true })).toBeVisible();
    await expect.poll(guest).toContain("undefined undefined Searchable");
    const prompt = page.getByRole("textbox", { name: "Message", exact: true });
    const removeImage = button("Remove image, Pasted image");
    await prompt.fill("Keep this draft");
    await expect(removeImage).toHaveCount(0);
    await button("Attach screenshot to draft").click();
    await expect(removeImage).toHaveCount(1);
    const preview = button("Preview Pasted image");
    await expect(preview).toHaveText("Pasted image");
    const attachment = preview.locator("img");
    await expect(attachment).toHaveAttribute("src", /^data:image\/png;base64,iVBORw0KGgo.{32}/);
    await expect
      .poll(() => attachment.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await removeImage.click();
    await expect(removeImage).toHaveCount(0);
    await expect(prompt).toHaveValue("Keep this draft");
    await expect(page.locator(".message.user")).toHaveCount(0);
    await address.press("Control+f");
    const search = page.getByRole("searchbox", { name: "Find in page" });
    await search.fill("Searchable");
    await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
    await search.press("Enter");
    await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
    await search.press("Escape");

    await visit("/two");
    await expect(page.getByRole("tab", { name: "Second page", exact: true })).toBeVisible();
    await button("Go back").click();
    await expect(address).toHaveValue(origin + "/one");
    await button("Go forward").click();
    await expect(address).toHaveValue(origin + "/two");

    await visit("/slow");
    await expect.poll(() => requests.includes("/slow")).toBe(true);
    await button("Stop loading").click();
    await expect(button("Reload")).toBeVisible();
    await expect(address).toHaveValue(origin + "/two");
    await expect.poll(guest).toContain("Searchable");

    await page.getByRole("button", { name: "Add tab", exact: true }).click();
    await page.getByRole("menuitem", { name: /New browser page/ }).click();
    await button("Paste HTML").click();
    await page.getByRole("textbox", { name: "HTML source" }).fill(
      `<p>Preview</p><script>
        fetch("${origin}/blocked").catch(() => document.body.append("Network blocked"));
        window.open("${origin}/popup");
      </script>`,
    );
    await button("Render in new tab").click();
    await expect.poll(guest).toContain("undefined undefined Preview");
    await expect.poll(guest).toContain("Network blocked");
    assert.ok(!requests.includes("/blocked") && !requests.includes("/popup"));
    await button("Use phone width").click();
    await expect
      .poll(() =>
        app.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]!
              .contentView.children.find((child) => child.getVisible())
              ?.getBounds().width,
        ),
      )
      .toBeLessThanOrEqual(390);
    await button("Close panel").click();
    await expect.poll(guest).toBeUndefined();
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
}
