// Opens the panel in a browser, without Copilot: node serve.mjs [folder] [--port number]
import { parseArgs } from "node:util";
import { createCanvasServer } from "./lib/server.mjs";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: "string", default: "0" } } });
const server = await createCanvasServer({ port: Number(values.port) });
const { url, panel } = await server.open("browser", { path: positionals[0] ?? process.cwd() });
console.log(`${panel.repo?.root ?? "No repository here"}\n${url}`);
