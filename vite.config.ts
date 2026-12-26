import { defineConfig, loadEnv, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { readdirSync, readFileSync } from "node:fs";
import net from "net";
import { Agent } from "node:http";
import { captureClientSource, recordClientBuild } from "./scripts/cloudflare-client.mjs";

// kokoro-js ships its voices but hardcodes remote URLs in the browser build.
// Keep the worker and main thread on the same version as the installed engine.
const voiceDir = path.resolve("node_modules/kokoro-js/voices");
const voicePrefix = "assets/kokoro-" + JSON.parse(readFileSync(path.join(voiceDir, "../package.json"), "utf8")).version + "/";
const bundledVoices = () => ({
  name: "kokoro-local-voices",
  apply: "build" as const,
  transform(code: string, id: string) {
    if (!id.replaceAll("\\", "/").includes("/kokoro-js/dist/")) return;
    const remote = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/";
    if (code.includes(remote)) return code.replaceAll(remote, "/" + voicePrefix);
  },
});

// https://vitejs.dev/config/
export default defineConfig(async ({ mode }): Promise<UserConfig> => {
  const env = loadEnv(mode, process.cwd(), "");
  const configuredApiPort = process.env.VITE_API_PORT || env.VITE_API_PORT;
  const explicit =
    configuredApiPort ||
    process.env.PORT ||
    env.PORT ||
    "3001";

  function isPortListening(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      socket.setTimeout(250);
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        resolve(false);
      });
      socket.once("error", () => {
        socket.destroy();
        resolve(false);
      });
      socket.connect(port, "127.0.0.1");
    });
  }

  async function resolveBackendPort(): Promise<string> {
    const candidates = configuredApiPort
      ? [explicit]
      : [explicit, "3001", "4000", "4001", "4002"].filter(
          (value, index, all) => all.indexOf(value) === index,
        );

    for (const port of candidates) {
      if (await isPortListening(Number.parseInt(port, 10))) return port;
    }

    return explicit;
  }

  const backendPort = await resolveBackendPort();
  if (backendPort !== explicit) {
    console.log(
      `\n[vite] Backend not on ${explicit}; using ${backendPort} for /api proxy.\n` +
        `  Set VITE_API_PORT=${backendPort} to silence this.\n`,
    );
  }

  const backendTarget = `http://127.0.0.1:${backendPort}`;
  let sameOrigin = false;
  let sourceRoot: string;
  let started: ReturnType<typeof captureClientSource>;

  return {
    plugins: [react(), bundledVoices(), {
      name: "studypod-client-receipt",
      apply: "build",
      configResolved(config) {
        sourceRoot = config.root;
        started = captureClientSource(sourceRoot);
        sameOrigin = !config.env.VITE_API_URL && !Object.hasOwn(config.define ?? {}, "import.meta.env.VITE_API_URL");
      },
      async writeBundle(output) {
        if (!output.dir) throw new Error("Missing client output directory");
        await recordClientBuild(path.resolve(output.dir), sameOrigin, sourceRoot, started);
      },
    }, {
      name: "speech-runtime",
      apply: "build",
      generateBundle() {
        for (const name of readdirSync(voiceDir).filter(file => file.endsWith(".bin"))) {
          this.emitFile({ type: "asset", fileName: voicePrefix + name, source: readFileSync(path.join(voiceDir, name)) });
        }
        const dir = path.resolve("node_modules/onnxruntime-web/dist");
        for (const name of ["ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.asyncify.mjs",
          "ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) {
          this.emitFile({ type: "asset", fileName: "assets/speech/" + name, source: readFileSync(path.join(dir, name)) });
        }
      },
    }, {
      name: "pdf-character-maps",
      apply: "build",
      generateBundle() {
        const dir = path.resolve("node_modules/pdfjs-dist/cmaps");
        for (const name of readdirSync(dir).filter(name => name.endsWith(".bcmap"))) {
          this.emitFile({ type: "asset", fileName: "assets/cmaps/" + name, source: readFileSync(path.join(dir, name)) });
        }
      },
    }],
    esbuild: {
      pure: mode === "production" ? ["console.log", "console.debug"] : [],
    },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": {
          target: backendTarget,
          agent: new Agent({ keepAlive: true }),
          changeOrigin: true,
          secure: false,
          configure: (proxy) => {
            proxy.on("error", (error) => {
              console.error(
                `\n[vite proxy] /api → ${backendTarget} failed: ${"code" in error ? error.code : error.message}\n` +
                  `  Is the backend running? Check the backend log for ` +
                  `"StudyPod Phoenix running on http://127.0.0.1:PORT".\n`,
              );
            });
          },
        },
      },
      // Cross-Origin Isolation headers for SharedArrayBuffer (required for Web Workers with ONNX)
      // Using 'credentialless' instead of 'require-corp' to allow loading external resources (ONNX models)
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "credentialless",
      },
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
      strictPort: true,
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "credentialless",
      },
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    optimizeDeps: {
      include: ["pdfjs-dist", "@mozilla/readability"],
    },
    worker: {
      plugins: () => [bundledVoices()],
      format: "es",
    },
    build: {
      sourcemap: false,
      rollupOptions: {
        output: {
          // The OCR worker resolves its language by literal filename.
          assetFileNames: asset => asset.names.includes("eng.traineddata.gz")
            ? "assets/ocr-[hash]/eng.traineddata.gz"
            : "assets/[name]-[hash][extname]",
        },
      },
    },
  };
});
