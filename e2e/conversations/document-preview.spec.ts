import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ separateProject: true });

function largePdf() {
  const stream = " ".repeat(800000) + "1 0 0 rg 0 0 320 240 re f\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Resources << >> /Contents 4 0 R >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
  ];
  let data = "%PDF-1.7\n";
  let offsets = "0000000000 65535 f \n";
  for (const [index, object] of objects.entries()) {
    offsets += String(data.length).padStart(10, "0") + " 00000 n \n";
    data += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  }
  // Keep the bulk of the fixture in an unreferenced stream, so the parser
  // needs only the page, the cross-reference table and the trailer.
  offsets += String(data.length).padStart(10, "0") + " 00000 n \n";
  const length = 30 * 1024 * 1024;
  data += "5 0 obj\n<< /Length " + length + " >>\nstream\n";
  const padding = Buffer.concat([Buffer.alloc(length, 32), Buffer.from("\nendstream\nendobj\n")]);
  const trailer =
    "xref\n0 6\n" +
    offsets +
    "trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n" +
    (data.length + padding.length) +
    "\n%%EOF\n";
  return Buffer.concat([Buffer.from(data), padding, Buffer.from(trailer)]);
}

test("a large PDF and CSV stay usable without sending a review comment", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const name = "Route map.pdf";
  const csv = "Daily readings.csv";
  await writeFile(join(workspace.dir, name), largePdf());
  await writeFile(
    join(workspace.dir, csv),
    Array.from({ length: 100000 }, (_, i) => i + ',"North, South",station ' + i).join("\n"),
  );
  for (const client of [desktop, page]) {
    await client.getByRole("button", { name: "Files", exact: true }).click();
    await client.getByTitle(name, { exact: true }).click();
    const canvas = client.getByLabel("PDF page 1", { exact: true });
    await expect
      .poll(
        () =>
          canvas.evaluate((el) =>
            Array.from((el as HTMLCanvasElement).getContext("2d")!.getImageData(5, 5, 1, 1).data),
          ),
        { timeout: 45000 },
      )
      .toEqual([255, 0, 0, 255]);
    await client.getByRole("button", { name: "Go back" }).click();
    await client.getByTitle(csv, { exact: true }).click();
    const table = client.getByRole("region", { name: "CSV", exact: true });
    await expect(table.getByText("North, South", { exact: true }).first()).toBeVisible({
      timeout: 20000,
    });
    await table.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const last = table.getByText("station 99999", { exact: true });
    await expect(last).toBeVisible();
    await client.getByRole("region", { name: "Project files" }).screenshot({
      path: test.info().outputPath(client === desktop ? "grid-desktop.png" : "grid-web.png"),
    });
    expect(await table.locator(".preview-row").count()).toBeLessThan(100);
    await client.getByRole("button", { name: "View source", exact: true }).click();
    await expect(
      client
        .getByRole("region", { name: "Source" })
        .getByText('0,"North, South",station 0', { exact: true }),
    ).toBeVisible();
    await client.getByRole("button", { name: "Show preview", exact: true }).click();
    if (client === page) {
      await table.getByText("station 0", { exact: true }).click();
      await client.getByLabel("Document comment").fill("Verify this station");
      await client.getByRole("button", { name: "Add to draft", exact: true }).click();
      await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        /Daily readings.csv[\s\S]*station 0[\s\S]*Verify this station/,
      );
    }
  }
});

// A single stored member makes archive fixtures portable across test hosts.
function archive(name: string, content: string, encrypted = false) {
  const filename = Buffer.from(name);
  const bytes = Buffer.from(content);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(encrypted ? 1 : 0, 6);
  header.writeUInt32LE(crc32(bytes), 14);
  header.writeUInt32LE(bytes.length, 18);
  header.writeUInt32LE(bytes.length, 22);
  header.writeUInt16LE(filename.length, 26);
  const directory = Buffer.alloc(46);
  directory.writeUInt32LE(0x02014b50);
  directory.writeUInt16LE(20, 4);
  header.copy(directory, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + filename.length, 12);
  end.writeUInt32LE(header.length + filename.length + bytes.length, 16);
  return Buffer.concat([header, filename, bytes, directory, filename, end]);
}

test("locked and unsafe packages explain the refusal and leave the next preview usable", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  for (const [file, bytes] of [
    ["Unsafe.zip", archive("../outside", "refuse")],
    ["Locked.zip", archive("note", "locked", true)],
    ["Guide.zip", archive("trails/north.txt", "North")],
    ["Guide.docx", archive("word/document.xml", "<document><p><t>North trail</t></p></document>")],
  ] as const)
    await writeFile(join(workspace.dir, file), bytes);
  await desktop.getByRole("button", { name: "Files", exact: true }).click();
  const files = desktop.getByRole("region", { name: "Project files" });
  for (const [name, message] of [
    ["Unsafe.zip", "Unsafe path"],
    ["Locked.zip", "Password-protected"],
    ["Guide.zip", "trails/north.txt"],
    ["Guide.docx", "North trail"],
  ] as const) {
    await files.getByTitle(name, { exact: true }).click();
    await expect(files.getByText(message, { exact: false }).first()).toBeVisible();
    await files.getByRole("button", { name: "Go back", exact: true }).click();
  }
});
