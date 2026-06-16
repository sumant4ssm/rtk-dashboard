import { spawn } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const apiPort = process.env.API_PORT || "3001";
const webPort = process.env.PORT || "3000";
const viteBin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");

const processes = [
  {
    name: "api",
    command: process.execPath,
    args: ["server/index.js"],
    env: { ...process.env, PORT: apiPort }
  },
  {
    name: "web",
    command: viteBin,
    args: ["--host", "127.0.0.1", "--port", webPort, "--strictPort"],
    env: process.env
  }
];

let shuttingDown = false;
const children = processes.map(({ name, command, args, env }) => {
  const child = spawn(command, args, {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });

  child.stdout.on("data", (chunk) => process.stdout.write(`[${name}] ${chunk}`));
  child.stderr.on("data", (chunk) => process.stderr.write(`[${name}] ${chunk}`));
  child.on("error", (error) => {
    process.stderr.write(`[${name}] ${error.message}\n`);
    if (shuttingDown) return;
    shuttingDown = true;
    children.forEach((other) => {
      if (other !== child && !other.killed) other.kill("SIGTERM");
    });
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    children.forEach((other) => {
      if (other !== child && !other.killed) other.kill("SIGTERM");
    });
    process.exit(code ?? (signal ? 1 : 0));
  });

  return child;
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  children.forEach((child) => {
    if (!child.killed) child.kill("SIGTERM");
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
