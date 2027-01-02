import { spawn } from "node:child_process";
import { access, constants, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";

const editors = z.enum(["VS Code", "Cursor", "Zed"]);
type Editor = z.infer<typeof editors>;

function candidates(editor: Editor) {
  if (process.platform === "win32") {
    const suffix = {
      "VS Code": "Microsoft VS Code/Code.exe",
      Cursor: "cursor/Cursor.exe",
      Zed: "Zed/Zed.exe",
    }[editor];
    return [join(homedir(), "AppData", "Local", "Programs"), process.env.ProgramFiles].flatMap(
      (root) => (root && isAbsolute(root) ? [join(root, suffix)] : []),
    );
  }
  if (process.platform === "darwin") {
    const suffix = {
      "VS Code": "Visual Studio Code.app/Contents/Resources/app/bin/code",
      Cursor: "Cursor.app/Contents/Resources/app/bin/cursor",
      Zed: "Zed.app/Contents/MacOS/cli",
    }[editor];
    return [join("/Applications", suffix), join(homedir(), "Applications", suffix)];
  }
  const bin = { "VS Code": "code", Cursor: "cursor", Zed: "zed" }[editor];
  return ["/usr/bin", "/usr/local/bin", "/snap/bin", join(homedir(), ".local", "bin")].map((dir) =>
    join(dir, bin),
  );
}

async function installed(editor: Editor) {
  for (const path of candidates(editor)) {
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      continue;
    }
  }
}

export async function installedEditors() {
  const available = await Promise.all(editors.options.map(installed));
  return editors.options.filter((_, index) => available[index]);
}

export function editorArgs(editor: Editor, path: string, line?: number) {
  if (!line) return [path];
  const location = path + ":" + line;
  return editor === "Zed" ? [location] : ["--goto", location];
}

export async function openLocalFile(
  input: unknown,
  reveal: (path: string) => void,
  resolve: (root: string, path: string) => Promise<string>,
) {
  const {
    action,
    root,
    path: relative,
    line,
  } = z
    .object({
      root: z.string().min(1).max(32768),
      action: z.union([editors, z.literal("reveal")]),
      path: z.string().max(32768),
      line: z.number().int().positive().max(2147483647).optional(),
    })
    .strict()
    .parse(input);
  const path = await resolve(root, relative);
  if (
    !isAbsolute(path) ||
    /\p{Cc}/u.test(path) ||
    path.startsWith("\\\\") ||
    path.startsWith("//") ||
    (await realpath(path)) !== path
  )
    throw Error("Choose a local project file.");
  if (action === "reveal") return reveal(path);
  if (process.env.TUKI_BACKGROUND_WINDOW === "1")
    throw Error("External editors are disabled in background mode.");
  const program = await installed(action);
  if (!program) throw Error("This editor is no longer available.");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, editorArgs(action, path, line), {
      shell: false,
      stdio: "ignore",
      windowsHide: true,
      detached: true,
    });
    child.once("error", () => reject(Error("Could not open the editor.")));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
