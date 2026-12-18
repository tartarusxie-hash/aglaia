import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PROJECT_NAME = "aglaia";
const PRODUCTION_URL = "https://aglaia.design";

async function execute(command, args, options = {}) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || process.cwd(),
      env: { ...process.env, NO_COLOR: "1", ...(options.env || {}) },
      stdio: ["inherit", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (stdout.trim()) process.stdout.write(stdout.endsWith("\n") ? stdout : `${stdout}\n`);
      if (code === 0) resolveCommand({ stdout });
      else reject(new Error(`${command} ${args.join(" ")} 退出码 ${code}`));
    });
  });
}

function deploymentUrl(output) {
  const clean = String(output).replace(/\u001b\[[0-9;]*m/g, "");
  const url = clean.match(/https:\/\/(?:[a-z0-9-]+\.)+pages\.dev\/?/i)?.[0];
  if (!url) throw new Error("无法从 Wrangler 输出中识别候选部署地址");
  return url.replace(/\/$/, "");
}

export async function waitForPreviewReady(base, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const sleep = options.sleep || ((ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)));
  const intervalMs = options.intervalMs ?? 2000;
  const timeoutMs = options.timeoutMs ?? 60000;
  const startedAt = Date.now();
  let attempts = 0;
  let lastStatus = 0;

  while (Date.now() - startedAt <= timeoutMs) {
    attempts += 1;
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
    try {
      const response = await fetchImpl(`${base}/api/auth/me`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(Math.min(10000, remainingMs)),
      });
      lastStatus = response.status;
      if (lastStatus === 401) return { status: 401, attempts };
    } catch {
      lastStatus = 0;
    }
    if (Date.now() - startedAt >= timeoutMs) break;
    await sleep(intervalMs);
  }

  throw new Error(`候选部署接口未在 ${Math.round(timeoutMs / 1000)} 秒内就绪：/api/auth/me 最近返回 ${lastStatus || "网络错误"}，预期 401`);
}

export async function runDeployment(options = {}) {
  const runCommand = options.runCommand || execute;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outRoot = options.outRoot || `qa/deploy-gate/${timestamp}`;
  mkdirSync(outRoot, { recursive: true });

  for (const args of [["run", "test:production"], ["run", "test:worker"], ["run", "test:gate"], ["run", "build"]]) {
    await runCommand("npm", args);
  }

  const previewDeploy = await runCommand("npx", ["wrangler", "pages", "deploy", "dist", "--project-name", PROJECT_NAME, "--branch", "release-candidate"]);
  const previewUrl = deploymentUrl(previewDeploy.stdout);
  const waitForReady = options.waitForReady || waitForPreviewReady;
  const audit = options.audit || (async ({ base, phase }) => {
    const out = `${outRoot}/${phase}`;
    let auditError;
    try {
      await runCommand("node", ["scripts/qa-launch-audit.mjs"], { env: { AGLAIA_BASE_URL: base, AGLAIA_QA_OUT: out, AGLAIA_AUDIT_PHASE: phase } });
    } catch (error) {
      auditError = error;
    }
    try {
      return JSON.parse(readFileSync(`${out}/report.json`, "utf8"));
    } catch {
      throw auditError || new Error(`${phase} 验收没有生成报告`);
    }
  });

  await waitForReady(previewUrl);
  const previewReport = await audit({ base: previewUrl, phase: "preview" });
  if (!previewReport.ok) throw new Error(`候选部署验收失败，已阻止正式发布：${(previewReport.failures || []).join("；")}`);

  const productionDeploy = await runCommand("npx", ["wrangler", "pages", "deploy", "dist", "--project-name", PROJECT_NAME, "--branch", "main"]);
  const productionUrl = deploymentUrl(productionDeploy.stdout);
  const productionReport = await audit({ base: PRODUCTION_URL, phase: "production" });
  if (!productionReport.ok) throw new Error(`正式站点复检失败，请立即处理：${(productionReport.failures || []).join("；")}`);

  return { ok: true, previewUrl, productionUrl, reports: outRoot };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    const result = await runDeployment();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
