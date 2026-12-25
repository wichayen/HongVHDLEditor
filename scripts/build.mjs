// Bundles the page (src/) into static/editor.js. Add --watch to rebuild on change.
import esbuild from "esbuild";
import { copyFile } from "node:fs/promises";

const watch = process.argv.includes("--watch");
// The timing editor comes from the WavedromEditor repository, with its own styles.
await copyFile("node_modules/obsidian-wavedrom-timing-editor/styles.css", "static/timing.css");
const ctx = await esbuild.context({
  entryPoints: ["src/app.ts"], outfile: "static/editor.js", bundle: true, format: "iife", target: "es2022",
  minify: !watch, sourcemap: watch ? "inline" : false, legalComments: "eof", logLevel: "info",
});
if (watch) await ctx.watch();
else { await ctx.rebuild(); await ctx.dispose(); }
