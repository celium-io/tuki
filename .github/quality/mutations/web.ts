import type { MutationSuite } from "../mutation-case.ts";

const webHostFiles = {
  root: "apps/web",
  file: "host.ts",
  spec: "host.test.ts",
};

export const webHost: MutationSuite = {
  name: "web-host",
  node: [
    {
      ...webHostFiles,
      name: "only the paired listener serves the phone entry",
      from: 'page.replace("<html ", \'<html data-paired="true" \')',
      to: "page",
      message: "paired page missing marker",
    },
    {
      ...webHostFiles,
      name: "the local web port survives restarts and a temporary conflict",
      from: "if (!preferred) {",
      to: "{",
      message: "keep the original port for recovery",
    },
  ],
};
