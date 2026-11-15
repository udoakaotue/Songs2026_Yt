import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import dotenv from "dotenv";
import path from "node:path";
import playlistHandler from "./api/playlist";
import coverHandler from "./api/cover";

export default defineConfig(({ mode }) => {
  dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
  const env = loadEnv(mode, process.cwd(), "");
  for (const [k, v] of Object.entries(env)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }

  return {
    plugins: [
      react(),
      {
        name: "vercel-api-dev-middleware",
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            if (req.url?.startsWith("/api/playlist")) {
              await playlistHandler(req, res);
              return;
            }
            if (req.url?.startsWith("/api/cover")) {
              await coverHandler(req, res);
              return;
            }
            next();
          });
        },
      },
    ],
  };
});
