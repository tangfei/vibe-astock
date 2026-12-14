import fs from "node:fs";
import path from "node:path";
import { RUN_ID_RE, stages, type RunConfig } from "./config.ts";
import { loadLedgerFromDisk, saveLedger, type Ledger } from "./fetchrun.ts";
import { readJson, sha256File } from "./fsutil.ts";
import type { CalcRecord, Manifest, StageRecord } from "./merge.ts";
import type { StageOutput } from "./validator.ts";

export function checkpointStages(manifest: Partial<Manifest> | null): StageRecord[] {
  const order = stages();
  if (!manifest || manifest.test_scenario || manifest.seeded_from || manifest.partial_run || manifest.scoped_task ||
      manifest.user_reports?.length || !Array.isArray(manifest.stages) ||
      (manifest.endpoint_scope !== "core" && manifest.endpoint_scope !== "full") ||
      !Array.isArray(manifest.execution_scope) || manifest.execution_scope.join(",") !== order.join(",")) return [];
  const prefix: StageRecord[] = [];
  // The final stage also performs report delivery. Retry it if delivery was interrupted.
  for (const stage of order.slice(0, -1)) {
    const record = manifest.stages[prefix.length];
    if (record?.stage !== stage || record.validator_ok !== true || record.status === "failed") break;
    if (record.status !== "complete" && record.status !== "incomplete" && record.status !== "skipped") break;
    prefix.push(record);
  }
  return prefix;
}

export function restoreResearchCheckpoint(cfg: RunConfig, sourceId: string, calcVersion: string) {
  if (!RUN_ID_RE.test(sourceId) || sourceId === cfg.runId) throw new Error("无效的研究断点");
  const source = path.join(cfg.dataRoot, "runs", sourceId);
  const requireDir = (dir: string) => {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("研究断点目录无效");
  };
  requireDir(path.dirname(source));
  requireDir(source);
  for (const dir of ["fetch", "raw", "calcs", "stages"]) requireDir(path.join(source, dir));
  const file = (dir: string, name: string) => {
    if (!name || name === "." || name === ".." || /[/\\:]/.test(name)) throw new Error("研究断点文件名无效");
    const p = path.join(source, dir, name);
    if (!fs.lstatSync(p).isFile()) throw new Error("研究断点文件无效");
    return p;
  };
  const manifest = readJson<Manifest>(file("", "manifest.json"));
  const records = checkpointStages(manifest);
  if (!records.length || manifest.run_id !== sourceId || manifest.symbol !== cfg.symbol || manifest.market !== cfg.market ||
      manifest.endpoint_scope !== cfg.endpointScope || manifest.registry_version !== cfg.registryVersion ||
      manifest.constitution?.sha256 !== sha256File(cfg.constitutionPath) || manifest.calc_version !== calcVersion ||
      calcVersion === "unknown") throw new Error("研究断点与当前运行配置不兼容，请使用「全部重跑」");

  const restored = new Set(records.map((r) => r.stage));
  const ledger: Ledger = {};
  const copy = (dir: string, name: string, digest?: string | null) => {
    const dest = path.join(cfg.runDir, dir, name);
    fs.copyFileSync(file(dir, name), dest);
    if (digest != null && sha256File(dest) !== digest) throw new Error("研究断点取数文件未通过完整性校验");
    return path.join(dir, name).split(path.sep).join("/");
  };
  file("fetch", "_ledger.json");
  for (const [id, entry] of Object.entries(loadLedgerFromDisk(source))) {
    if (!restored.has(entry.stage)) continue;
    if (id !== entry.script || !/^[a-z][a-z0-9_]*$/.test(id) || entry.injected || entry.synthetic_overlay ||
        entry.file !== `fetch/${id}.json` || !entry.sha256) {
      throw new Error("研究断点取数记录无效");
    }
    copy("fetch", `${id}.json`, entry.sha256);
    for (const [name, digest] of Object.entries(entry.raw_files)) copy("raw", name, digest);
    ledger[id] = entry;
  }
  saveLedger(cfg.runDir, ledger);

  const protectedPaths: string[] = [];
  const neededCalcs = new Set<string>();
  for (const stage of restored) {
    const name = `${stage}.json`;
    protectedPaths.push(copy("stages", name));
    const output = readJson<StageOutput>(path.join(cfg.runDir, "stages", name));
    for (const id of output.calculation_ids) neededCalcs.add(id);
  }
  const calcs = new Map<string, { name: string; record: CalcRecord }>();
  for (const name of fs.readdirSync(path.join(source, "calcs")).filter((name) => name.endsWith(".json"))) {
    const record = readJson<CalcRecord>(file("calcs", name));
    if (record.calculation_id) calcs.set(record.calculation_id, { name, record });
  }
  for (const id of neededCalcs) {
    const calc = calcs.get(id);
    if (!calc) throw new Error("研究断点缺少已完成阶段引用的计算");
    for (const ref of calc.record.inputs_refs ?? []) if (ref.ref_type === "calculation") neededCalcs.add(ref.ref_id);
    protectedPaths.push(copy("calcs", calc.name));
  }
  return { records, ledger, protectedPaths };
}
