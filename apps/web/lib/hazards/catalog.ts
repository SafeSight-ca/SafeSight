/**
 * The hazard models an admin can turn on or off per project (Setup > AI models).
 * `model` is the name saved with every check. A Spark model must also be in the
 * worker's MODELS list (docs/hazard-models-on-spark.md).
 */
export interface CatalogModel {
  key: string;
  label: string;
  runsOn: 'app' | 'spark';
  /** The model name a worker sends. Not set for the app's own check (Claude, or HAZARD_FAST_URL). */
  model?: string;
  about: string;
  /** Used until an admin chooses. */
  defaultOn: boolean;
}

export const APP_MODEL = 'claude';

export const HAZARD_CATALOG: readonly CatalogModel[] = [
  { key: APP_MODEL, label: 'Claude Haiku 5.5', runsOn: 'app', defaultOn: true, about: 'Checks each photo in seconds. Uses paid AI credits.' },
  { key: 'spark-qwen3.8-27b', label: 'Spark: qwen3.8-27b', runsOn: 'spark', model: 'qwen/qwen3.8-27b', defaultOn: true, about: 'Runs on the DGX Spark. About 1 to 2 minutes per photo.' },
  { key: 'spark-gemma-4-e4b', label: 'Spark: gemma-4-e4b', runsOn: 'spark', model: 'google/gemma-4-e4b', defaultOn: false, about: 'A small model on the DGX Spark.' },
];

export const catalogByKey = (key: string) => HAZARD_CATALOG.find((m) => m.key === key);
export const catalogByModel = (model: string) => HAZARD_CATALOG.find((m) => m.model === model);
