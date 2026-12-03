// V8 old-space cap for the server process. It must stay strictly below the
// container memory limit so Node runs GC instead of being OOMKilled: native
// memory (nginx, sharp/libvips, ONNX Runtime) lives outside the V8 heap, and
// the image-classification worker isolate is capped separately in code
// (IMAGE_CLASSIFICATION_WORKER_HEAP_MB).
const maxOldSpaceMb = process.env.NODE_MAX_OLD_SPACE_SIZE || "448";

module.exports = {
  apps: [
    {
      name: "proxy",
      script: "nginx",
      args: ["-g", "daemon off;"],
      autorestart: false,
      env: {
        NODE_ENV: "production",
      },
    },
    {
      name: "server",
      script: "dist/App.js",
      node_args: "--max-old-space-size=" + maxOldSpaceMb,
      // Restart a crashed API process instead of letting the container exit.
      autorestart: true,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
