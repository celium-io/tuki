import type { Plugin } from "vite";

// The npm package omits the license file from the source release.
// https://github.com/excalidraw/excalidraw/blob/v0.18.1/LICENSE
// Font attributions come from the WOFF2 name tables. Excalifont omits
// the OFL text that ships inside Virgil and in Excalifont's source.
const notice = `/*!
MIT License

Copyright (c) 2020 Excalidraw

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

The following fonts use the SIL Open Font License, Version 1.1.

Assistant: Copyright 2020 The Assistant Project Authors (https://github.com/hafontia/Assistant). Copyright 2010 The Source Sans Pro Authors (https://github.com/adobe-fonts/source-sans-pro), with Reserved Font Name 'Source'. Source is a trademark of Adobe Systems Incorporated in the United States and/or other countries.
CascadiaCode: © 2020 Microsoft Corporation. All Rights Reserved. Copyright (c) 2019 - Present, Microsoft Corporation, with Reserved Font Name Cascadia Code.
Excalifont: Copyright (c) 2024 by Excalidraw. All rights reserved.
Lilita: Copyright (c) 2011 Juan Montoreano (juan@remolacha.biz), with Reserved Font Names "Lilita One"
Nunito: Copyright 2014 The Nunito Project Authors (https://github.com/googlefonts/nunito)
Virgil: Copyright (c) 2011 by Your Own Font Foundry. All rights reserved.

SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
*/`;

const mermaid = "@excalidraw/mermaid-to-excalidraw";
const editorChunk =
  /[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/](?:prod|dev)[\\/]chunk-[^\\/]+\.js$/;
const font = /"(\.\/fonts\/([^/"]+)\/[^"]+\.woff2)"/g;

/**
 * Points the editor's fonts at bundled files. Excalidraw otherwise adds a public CDN to every
 * font. Its 13 MB Chinese fallback is replaced with the editor's own marker for a system font.
 * So is Liberation Sans, which only the editor's server rendering uses.
 */
export function localFonts(code: string, bundled: (path: string) => string) {
  let count = 0;
  const local = code.replace(font, (_, path: string, family: string) => {
    count++;
    return ["Xiaolai", "Liberation"].includes(family) ? '"local:"' : bundled(path);
  });
  return count ? local : undefined;
}

/** Keeps the whiteboard editor offline. Every build that includes the client needs it. */
export function whiteboardAssets(): Plugin {
  let found = false;
  let building = false;
  const stub = "\0whiteboard-mermaid";
  const withoutMermaid = {
    name: "tuki:whiteboard-mermaid",
    resolveId: (source: string) => (source === mermaid ? stub : undefined),
    load: (id: string) =>
      id === stub
        ? 'export function parseMermaidToExcalidraw() { throw new Error("Not supported"); }'
        : undefined,
  };
  return {
    ...withoutMermaid,
    name: "tuki:whiteboard-assets",
    config: (_, { command }) => {
      building = command === "build";
      if (building) return;
      // The development server bundles dependencies ahead of time with its own plugins.
      const served = {
        name: "tuki:whiteboard-fonts",
        transform(code: string, id: string) {
          if (!editorChunk.test(id)) return;
          const folder = id.replaceAll("\\", "/").replace(/^\/|[^/]+$/g, "");
          return localFonts(
            code,
            (path) => `new URL("/@fs/${folder + path.slice(2)}", location.href).href`,
          );
        },
      };
      return { optimizeDeps: { rolldownOptions: { plugins: [withoutMermaid, served] } } };
    },
    transform(code, id) {
      if (!building || !editorChunk.test(id)) return;
      const local = localFonts(code, (path) => `new URL("${path}", import.meta.url).href`);
      if (!local) return;
      found = true;
      return { code: local, map: null };
    },
    augmentChunkHash(chunk) {
      if (chunk.moduleIds.some((id) => editorChunk.test(id))) return notice;
    },
    generateBundle(_, bundle) {
      // A changed package layout would silently restore the CDN.
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk" || !Object.keys(file.modules).some((id) => editorChunk.test(id)))
          continue;
        if (!found) this.error("The whiteboard fonts moved. Update editorAssets.ts.");
        // Minification can strip even legal comments from renderChunk.
        file.code += "\n" + notice + "\n";
      }
    },
  };
}
