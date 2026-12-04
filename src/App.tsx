import { useEffect, useState } from 'react';
import type { Delimiter } from './data/csvParser';
import {
  deserializeDatasetFromRepoJson,
  importTabIntoDataset,
  type RemnantsDataset,
  type RemnantsTabName,
} from './data/tabs';
import {
  clearPersistedDataset,
  downloadRepoJsonFile,
  loadPersistedDataset,
  savePersistedDataset,
} from './storage/datasetStorage';
import { TopBar, type WorkspaceView } from './components/TopBar';
import { OverviewView } from './components/OverviewView';
import { DataImporterView } from './components/DataImporterView';
import { RulesHarnessView } from './components/RulesHarnessView';
import { ArchitectureView } from './components/ArchitectureView';

export default function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>('overview');
  const [selectedTab, setSelectedTab] = useState<RemnantsTabName>('Card List');
  const [dataset, setDataset] = useState<RemnantsDataset>(() => loadPersistedDataset());
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    savePersistedDataset(dataset);
  }, [dataset]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const handleOpenTabInImporter = (tabName: RemnantsTabName) => {
    setSelectedTab(tabName);
    setActiveView('importer');
  };

  const handleImportTab = (
    tabName: RemnantsTabName,
    rawText: string,
    delimiter?: Delimiter
  ): string | null => {
    const result = importTabIntoDataset(dataset, tabName, rawText, delimiter);
    if (result.error) return result.error;
    setDataset(result.dataset);
    return null;
  };

  const handleImportRepoJson = (jsonText: string): string | null => {
    const result = deserializeDatasetFromRepoJson(jsonText);
    if (result.error || !result.dataset) return result.error ?? 'Failed to parse JSON bundle.';
    setDataset(result.dataset);
    return null;
  };

  const handleResetDataset = () => {
    setDataset(clearPersistedDataset());
  };

  const handleExportJson = () => {
    downloadRepoJsonFile(dataset);
    setNotice('Exported remnants-dataset.json ready to commit to your GitHub repository.');
  };

  return (
    <div className="min-h-screen bg-[#0F172A] text-[#F8FAFC] flex flex-col">
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onExportJson={handleExportJson}
      />

      {notice && (
        <div className="border-b border-[#16A34A]/50 bg-[#16A34A]/10">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between px-6 py-2.5 text-xs text-[#86EFAC]">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="flex-1">
        {activeView === 'overview' && (
          <OverviewView
            dataset={dataset}
            onOpenTabInImporter={handleOpenTabInImporter}
            onOpenHarness={() => setActiveView('harness')}
          />
        )}

        {activeView === 'importer' && (
          <DataImporterView
            dataset={dataset}
            selectedTab={selectedTab}
            onSelectTab={setSelectedTab}
            onImportTab={handleImportTab}
            onImportRepoJson={handleImportRepoJson}
            onResetDataset={handleResetDataset}
          />
        )}

        {activeView === 'harness' && <RulesHarnessView dataset={dataset} />}

        {activeView === 'architecture' && (
          <ArchitectureView
            dataset={dataset}
            onOpenTabInImporter={handleOpenTabInImporter}
            onOpenHarness={() => setActiveView('harness')}
          />
        )}
      </main>
    </div>
  );
}
