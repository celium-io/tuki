import { expect } from "@playwright/test";
import { test } from "../../../../e2e/fixtures/desktop.ts";
import { join } from "node:path";
import { desktopOptions } from "../../../../e2e/fixtures/scripted-workspace.ts";
import { desktopDir, peer } from "@tuki/testing/paths";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempDisposable, writeFile, readFile } from "node:fs/promises";

test("a lost renderer recovers once and asks before a second reload", async ({
  desktop: { app, page, prompt, root },
}) => {
  const log = join(root, "recovery");
  await app.evaluate(({ BrowserWindow, dialog }, log) => {
    const fs = process.getBuiltinModule("fs");
    const host = BrowserWindow.getAllWindows()[0]!.webContents;
    host.on("did-finish-load", () => fs.appendFileSync(log, "loaded\n"));
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as Electron.MessageBoxOptions;
      fs.appendFileSync(log, options.buttons?.join(" / ") + "\n");
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, log);
  const events = () => readFile(log, "utf8").catch(() => "");
  const crash = () =>
    app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.emit(
        "render-process-gone",
        {},
        { reason: "crashed", exitCode: 1 },
      );
    });
  await prompt().fill("Keep this edit");
  await crash();
  await expect.poll(events).toBe("loaded\n");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Keep this edit",
  );
  await crash();
  await expect.poll(events).toBe("loaded\nRetry / Quit Tuki\nloaded\n");
  await expect(prompt()).toHaveValue("Keep this edit");
  // A full-page screenshot can work even when clipped captures stall after reload.
  await prompt().screenshot();
  const win = await app.browserWindow(page);
  expect(await win.evaluate((win) => win.isVisible() || win.isFocused())).toBe(false);
  await app.evaluate(({ BrowserWindow }) => {
    const host = BrowserWindow.getAllWindows()[0]!.webContents;
    host.emit("unresponsive");
    host.emit("unresponsive");
  });
  await expect.poll(events).toBe("loaded\nRetry / Quit Tuki\nloaded\nWait / Reload\n");
});

// Playwright's debugger can suspend the replacement page after a crash.
// Run the built main process without attaching and observe the new renderer.
test("a real renderer crash restores the latest unsent text in a new process", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "window-"));
  const profile = join(dir.path, "profile");
  const launch = desktopOptions({
    ...process.env,
    TUKI_WORKSPACE: dir.path,
    TUKI_DATA_DIR: profile,
    TUKI_CLAUDE_ADAPTER: peer,
    TUKI_CODEX_ADAPTER: peer,
    TUKI_BACKGROUND_WINDOW: "0",
  });
  // Even a direct launch with inherited interactive settings must stay hidden.
  expect(launch.env.TUKI_BACKGROUND_WINDOW).toBe("1");
  delete launch.env.ELECTRON_RUN_AS_NODE;
  delete launch.env.ELECTRON_RENDERER_URL;
  const main = join(dir.path, "crash.cjs");
  const result = join(dir.path, "result");
  await writeFile(
    main,
    `
 const {app}=require("electron");
 const desktop=${JSON.stringify(desktopDir)};
 app.setAppPath(desktop);
 app.on("browser-window-created",(_,win)=>{
   if(win.isVisible()||win.isFocused()) app.exit(2);
   for(const event of ["show","focus","restore"]) win.on(event,()=>app.exit(2));
 });
 app.once("browser-window-created",(_,win)=>{
   const host=win.webContents;
   let first;
   host.on("did-finish-load",async()=>{
     if (!host.getURL().startsWith("file:")) return;
     if(app.getPath("userData")!==process.env.TUKI_DATA_DIR) return app.quit();
     const value=await host.executeJavaScript(\`new Promise(resolve=>{
       const timer=setInterval(()=>{
         const el=document.querySelector(".composer textarea");
         if(!el)return;
         clearInterval(timer);
         if(\${!first}){
           Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"Orchard");
           el.dispatchEvent(new Event("input",{bubbles:true}));
         }
         resolve(el.value);
       },50)
     })\`);
     if(!first){
       first=host.getOSProcessId();
       host.forcefullyCrashRenderer();
     }else{
       require("node:fs").writeFileSync(${JSON.stringify(result)},JSON.stringify([first!==host.getOSProcessId(),value]));
       app.quit();
     }
   });
 });
 setTimeout(()=>app.quit(),30000).unref();
 require(desktop+"/out/main/index.js");
 `,
  );
  const app = spawn(launch.executablePath, [launch.args[0]!, main], {
    cwd: launch.cwd,
    env: launch.env,
    windowsHide: true,
    stdio: "ignore",
  });
  try {
    expect(await once(app, "exit", { signal: AbortSignal.timeout(40000) })).toEqual([0, null]);
    expect(JSON.parse(await readFile(result, "utf8"))).toEqual([true, "Orchard"]);
  } finally {
    if (app.exitCode === null) app.kill();
  }
});
