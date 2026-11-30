/** Durable materialization of bundled provider model metadata. */
import { and, eq, sql } from "drizzle-orm";
import type { LianRouterDatabase } from "../../persistence/postgres";
import { models } from "../../persistence/schema";
import type { ModelDefinition, ProviderRegistry } from "../provider-registry";

export async function seedBundledModels(
  db: LianRouterDatabase,
  builtinModels: ReadonlyMap<string, readonly ModelDefinition[]>,
  registry: ProviderRegistry,
): Promise<void> {
  const replacementModes = new Set(
    [...builtinModels.keys()].filter((providerId) => registry.modelDiscoveryMode(providerId) === "replace"),
  );
  const discoveredProviders = new Set<string>();
  const manualModels = new Map<string, Set<string>>();
  for (const providerId of replacementModes) {
    const existingRows = await db
      .select({ modelId: models.modelId, source: models.source })
      .from(models)
      .where(eq(models.providerId, providerId));
    if (existingRows.some((row) => row.source === "discovered")) discoveredProviders.add(providerId);
    const manualIds = new Set(existingRows.filter((row) => row.source === "manual").map((row) => row.modelId));
    if (manualIds.size > 0) manualModels.set(providerId, manualIds);
  }
  for (const [providerId, definitions] of builtinModels) {
    if (definitions.length === 0 || (replacementModes.has(providerId) && discoveredProviders.has(providerId))) continue;
    const pairs = definitions.map((definition) => sql`(${definition.modelId}, ${definition.endpointPath})`);
    await db.delete(models).where(and(
      eq(models.providerId, providerId),
      eq(models.source, "builtin"),
      sql`(${models.modelId}, ${models.endpointPath}) NOT IN (${sql.join(pairs, sql`, `)})`,
    ));
  }
  const now = new Date();
  const seen = new Set<string>();
  const rows = [...builtinModels.entries()]
    .filter(([providerId]) => !discoveredProviders.has(providerId))
    .flatMap(([providerId, definitions]) => definitions.flatMap((definition) => {
      if (manualModels.get(providerId)?.has(definition.modelId)) return [];
      const key = `${providerId}\u0000${definition.modelId}\u0000${definition.endpointPath}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [
        {
          providerId,
          modelId: definition.modelId,
          wireFamily: definition.wireFamily,
          endpointPath: definition.endpointPath,
          contextLimit: definition.contextLimit,
          outputLimit: definition.outputLimit,
          modalities: definition.modalities,
          reasoning: definition.reasoning,
          toolCall: definition.toolCall,
          webSearch: definition.webSearch,
          cost: definition.cost,
          source: "builtin",
          sourceUpdatedAt: now,
          enabled: true,
        },
      ];
    }));
  if (rows.length === 0) return;
  // Static metadata belongs only to fallback rows. Discovered snapshots carry
  // live limits and capability flags; preserving them is what keeps a replace
  // roster stable across restarts. `enabled` remains operator-owned.
  await db.insert(models).values(rows).onConflictDoUpdate({
    target: [models.providerId, models.modelId, models.endpointPath],
    set: {
      wireFamily: sql`excluded.wire_family`,
      endpointPath: sql`excluded.endpoint_path`,
      contextLimit: sql`excluded.context_limit`,
      outputLimit: sql`excluded.output_limit`,
      modalities: sql`excluded.modalities`,
      reasoning: sql`excluded.reasoning`,
      toolCall: sql`excluded.tool_call`,
      webSearch: sql`excluded.web_search`,
      cost: sql`excluded.cost`,
      source: sql`'builtin'`,
      sourceUpdatedAt: sql`excluded.source_updated_at`,
    },
  });
}
