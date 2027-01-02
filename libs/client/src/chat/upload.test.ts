import assert from "node:assert/strict";
import { test } from "node:test";
import { uploadFiles } from "./upload.ts";

for (const legacy of [false, true])
  test(
    "an archive crosses chunk boundaries one acknowledgement at a time, legacy WebView " + legacy,
    async (t) => {
      const native = Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64");
      if (legacy && native) {
        Object.defineProperty(Uint8Array.prototype, "toBase64", { value: undefined });
        t.after(() => {
          Object.defineProperty(Uint8Array.prototype, "toBase64", native);
        });
      }
      const mib = 1024 * 1024;
      const bytes = Buffer.alloc(2 * mib + 17);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
      const file = new File([bytes], "survey.zip");
      const slice = file.slice.bind(file);
      let acknowledged = 0;
      file.slice = (start, end) => {
        assert.equal(start, acknowledged);
        assert.equal(end, Math.min(acknowledged + mib, file.size));
        return slice(start, end);
      };
      const progress: number[] = [];
      const ids = new Set<string>();
      const committed = await uploadFiles(
        [file],
        async (part) => {
          assert.equal(part.type, "uploadChunk");
          ids.add(part.uploadId);
          assert.equal(part.offset, acknowledged);
          const chunk = Buffer.from(part.data, "base64");
          assert.deepEqual(chunk, bytes.subarray(acknowledged, acknowledged + mib));
          await Promise.resolve();
          acknowledged += chunk.length;
        },
        async ([image]) => {
          assert.equal(acknowledged, bytes.length);
          assert.equal(image?.data, "");
          assert.equal(image?.stored?.size, bytes.length);
          assert.deepEqual([...ids], [image?.stored?.id]);
          return true;
        },
        (_, percent) => progress.push(percent),
        new AbortController().signal,
        0,
      );
      assert.equal(committed, true);
      assert.deepEqual(progress, [49, 99, 100]);
    },
  );
