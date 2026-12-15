import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { readdirSync, readFileSync } from "node:fs";
import net from "net";
import { Agent } from "node:http";

// https://vitejs.dev/config/
export default defineConfig(async ({ mode }) => {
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

  return {
    plugins: [react(), {
      name: "speech-runtime",
      apply: "build",
      generateBundle() {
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
                `\n[vite proxy] /api → ${backendTarget} failed: ${error.code}\n` +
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
