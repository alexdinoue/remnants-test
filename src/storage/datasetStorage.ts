import {
  createSeedDataset,
  deserializeDatasetFromRepoJson,
  serializeDatasetToRepoJson,
  type RemnantsDataset,
} from '../data/tabs';

const STORAGE_KEY = 'remnants_workbench_dataset_v1';

export function loadPersistedDataset(): RemnantsDataset {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeedDataset();
    const { dataset } = deserializeDatasetFromRepoJson(raw);
    return dataset ?? createSeedDataset();
  } catch {
    return createSeedDataset();
  }
}

export function savePersistedDataset(dataset: RemnantsDataset): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeDatasetToRepoJson(dataset));
  } catch {
    // Ignore quota failures in restricted browsing contexts
  }
}

export function clearPersistedDataset(): RemnantsDataset {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
  return createSeedDataset();
}

export function downloadRepoJsonFile(dataset: RemnantsDataset): void {
  const json = serializeDatasetToRepoJson(dataset);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'remnants-dataset.json';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
