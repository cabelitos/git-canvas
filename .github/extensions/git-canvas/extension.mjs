import { CanvasError, createCanvas, joinSession } from "@github/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { actions } from "./lib/actions.mjs";
import { createCanvasServer } from "./lib/server.mjs";

const [declaration] = manifest.canvases;
const server = await createCanvasServer();

const canvas = createCanvas({
  ...declaration,
  actions: declaration.actions.map((action) => ({
    ...action,
    handler: async ({ instanceId, input }) => {
      const panel = server.get(instanceId);
      if (!panel) throw new CanvasError("not_open", "This panel is closed. Open the canvas again first.");
      try {
        return await actions[action.name](panel, input ?? {});
      } catch (error) {
        throw new CanvasError(error.code ?? "failed", error.message);
      }
    },
  })),
  async open({ instanceId, input, session, workingDirectory }) {
    const { url, panel } = await server.open(instanceId, {
      path: input?.path ?? workingDirectory ?? process.cwd(),
      ask: (prompt) => session.send({ prompt }),
    });
    return { url, title: panel.repo ? `Git: ${panel.repo.name}` : declaration.displayName };
  },
  onClose: ({ instanceId }) => server.close(instanceId),
});

await joinSession({ canvases: [canvas] });
