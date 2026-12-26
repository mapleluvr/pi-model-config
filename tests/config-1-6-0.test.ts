import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { writeModelsConfig, readModelsConfig } from "../config.ts";
import { validateModelsCandidate } from "../config-validation.ts";
import { customProviderNeedsProviderApi } from "../model-editor.ts";
import { editCompatDraft } from "../field-editors.ts";
import { createScriptedUi } from "./helpers/scripted-ui.ts";

const qwen = "qwen-token-plan-individual-cn";

test("Qwen Individual CN can add a model and inherit Pi's built-in API and endpoint", async () => {
  assert.equal(customProviderNeedsProviderApi(qwen, {}), false);
  assert.equal(customProviderNeedsProviderApi(`${qwen}-custom`, {}), true);
  const dir = await mkdtemp(join(tmpdir(), "pi-qwen-cn-"));
  try {
    const modelsPath = join(dir, "models.json");
    const candidate = { providers: { [qwen]: { models: [{ id: "test-alias" }] } } };
    writeModelsConfig(candidate, modelsPath);
    assert.deepEqual(readModelsConfig(modelsPath), candidate);
    const runtime = await ModelRuntime.create({ modelsPath, authPath: join(dir, "auth.json"),
      modelsStorePath: join(dir, "store.json"), refreshOnCreate: false, allowModelNetwork: false });
    assert.equal(runtime.getError(), undefined);
    const alias = runtime.getModel(qwen, "test-alias");
    // Preview IDs rotate. Compare against the current bundled catalog, independently of the alias.
    const builtin = getBuiltinModels(qwen).find(model => model.api === "openai-completions");
    assert.ok(alias && builtin);
    assert.ok(builtin.baseUrl && builtin.api);
    assert.equal(alias.baseUrl, builtin.baseUrl);
    assert.equal(alias.api, builtin.api);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

function atEveryScope(compat: Record<string, unknown>) {
  return { providers: { openai: { compat, models: [{ id: "custom", compat }], modelOverrides: { other: { compat } } } } };
}

test("Pi 1.6 compat values are checked at all three editable scopes", () => {
  const flags = ["requiresNonNullAssistantContent", "requiresToolsWithToolHistory", "supportsMessageThreads"];
  for (const promptCacheKeyMode of ["auto", "enabled", "disabled"]) {
    for (const v of [true, false]) {
      assert.deepEqual(validateModelsCandidate(atEveryScope({ promptCacheKeyMode, ...Object.fromEntries(flags.map(k => [k, v])) })), []);
    }
  }
  for (const [key, invalid] of [["promptCacheKeyMode", ["bogus", null, false]], ...flags.map(k => [k, ["false", null, 1]])] as [string, unknown[]][]) {
    for (const value of invalid) {
      const paths = validateModelsCandidate(atEveryScope({ [key]: value })).map(issue => issue.path).sort();
      assert.deepEqual(paths, ["compat", "models[0].compat", "modelOverrides.other.compat"].map(p => `$.providers.openai.${p}.${key}`).sort());
    }
  }
});

test("shared compat editor saves and clears all four fields without disturbing unknown keys", async () => {
  for (const scope of ["provider", "model"] as const) {
    const flags = ["requiresNonNullAssistantContent (OpenAI)", "requiresToolsWithToolHistory (OpenAI)", "supportsMessageThreads (Anthropic)"];
    const existing = { future: { keep: true } };
    const set = createScriptedUi({ selects: [...flags.flatMap(f => [`[默认] ${f}`, "false"]),
      "promptCacheKeyMode (OpenAI+Responses) = (未设置)", "enabled", "保存并返回"] });
    const saved = await editCompatDraft(set.ctx, "Compat", existing, undefined, scope);
    assert.deepEqual(saved, { status: "save", value: { ...existing, requiresNonNullAssistantContent: false,
      requiresToolsWithToolHistory: false, supportsMessageThreads: false, promptCacheKeyMode: "enabled" } });
    assert.ok(saved.status === "save");
    const clear = createScriptedUi({ selects: [...flags.flatMap(f => [`[false] ${f}`, "使用默认值"]),
      "promptCacheKeyMode (OpenAI+Responses) = enabled", "清除", "保存并返回"] });
    assert.deepEqual(await editCompatDraft(clear.ctx, "Compat", saved.value, undefined, scope), { status: "save", value: existing });
  }
});
