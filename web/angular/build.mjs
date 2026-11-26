import { build } from "esbuild";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { transformAsync } from "@babel/core";
import linker from "@angular/compiler-cli/linker/babel";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
await build({
  absWorkingDir: process.cwd(),
  plugins: [
    {
      name: "angular-linker",
      setup(builder) {
        builder.onLoad({ filter: /\.mjs$/ }, async ({ path }) => {
          const source = await readFile(path, "utf8");
          if (!source.includes("ɵɵngDeclare")) return;
          const result = await transformAsync(source, {
            filename: path,
            configFile: false,
            babelrc: false,
            plugins: [linker],
          });
          return { contents: result.code, loader: "js" };
        });
      },
    },
  ],
  entryPoints: [".compiled/main.js"],
  outfile: "../static/platform/suite-ui.js",
  bundle: true,
  tsconfig: "tsconfig.json",
  minify: true,
  format: "iife",
  target: "es2022",
  legalComments: "inline",
  define: { ngDevMode: "false", ngJitMode: "false" },
});

// Produce a versioned Angular library for other suite applications to consume.
await build({
  absWorkingDir: process.cwd(),
  entryPoints: [".compiled/library/public-api.js"],
  outfile: ".compiled/library/suite-ui.mjs",
  bundle: true,
  packages: "external",
  format: "esm",
  tsconfig: "tsconfig.library.json",
});
await copyFile("suite-ui/package.json", ".compiled/library/package.json");

// The static recording-review preview uses the same compiled components as Go.
const preview = "../build";
await mkdir(preview, { recursive: true });
for (const [source, target] of Object.entries({
  "../static/platform/review-page.html": "index.html",
  "../static/platform/suite-ui.js": "suite-ui.js",
  "../static/platform/theme.css": "theme.css",
  "../static/platform/inter.css": "inter.css",
  "../src/style.css": "review.css",
  "../src/review.js": "review.js",
  "../src/view.html": "review.html",
  "../static/workbench.webm": "workbench.webm",
}))
  await copyFile(source, preview + "/" + target);
