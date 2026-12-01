import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Download,
  Upload,
  FileJson,
  Check,
  AlertCircle,
  Copy,
  Folder,
  ArrowRight,
  RefreshCw,
  FileText,
  CheckCircle2,
} from 'lucide-react';
import { UserCollection } from '../types/index.ts';
import {
  exportCollectionsToJSON,
  exportSingleCollectionToJSON,
  validateAndParseCollectionsJSON,
  ValidationResult,
} from '../utils/collectionExportImport.ts';

interface CollectionExportImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  collections: UserCollection[];
  onImportCollections: (
    imported: UserCollection[],
    mode: 'merge' | 'replace'
  ) => void;
  onSelectCollection?: (id: string) => void;
}

export const CollectionExportImportModal: React.FC<
  CollectionExportImportModalProps
> = ({
  isOpen,
  onClose,
  collections,
  onImportCollections,
  onSelectCollection,
}) => {
  const [activeTab, setActiveTab] = useState<'export' | 'import'>('export');

  // Export State
  const [selectedColIds, setSelectedColIds] = useState<string[]>(() =>
    collections.map((c) => c.id)
  );
  const [showJsonPreview, setShowJsonPreview] = useState(false);
  const [copied, setCopied] = useState(false);

  // Import State
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importInputType, setImportInputType] = useState<'file' | 'text'>('file');
  const [rawPastedJson, setRawPastedJson] = useState('');
  const [importedFileName, setImportedFileName] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [importSuccessMessage, setImportSuccessMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSelectedColIds(collections.map((c) => c.id));
  }, [collections, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setImportSuccessMessage(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // EXPORT HANDLERS
  const filteredExportCollections = collections.filter((c) =>
    selectedColIds.includes(c.id)
  );

  const handleToggleSelectCol = (id: string) => {
    setSelectedColIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    if (selectedColIds.length === collections.length) {
      setSelectedColIds([]);
    } else {
      setSelectedColIds(collections.map((c) => c.id));
    }
  };

  const handleTriggerExport = () => {
    if (filteredExportCollections.length === 0) return;
    exportCollectionsToJSON(filteredExportCollections);
  };

  const handleCopyExportJson = async () => {
    if (filteredExportCollections.length === 0) return;
    const jsonStr = JSON.stringify(
      {
        $schema: 'https://athenaeum.library/schemas/collections-v1.json',
        version: 1,
        appName: 'Athenaeum Course Library',
        exportedAt: new Date().toISOString(),
        collectionCount: filteredExportCollections.length,
        collections: filteredExportCollections,
      },
      null,
      2
    );
    try {
      await navigator.clipboard.writeText(jsonStr);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  // IMPORT HANDLERS
  const handleProcessRawJson = (content: string, fileName?: string) => {
    const res = validateAndParseCollectionsJSON(content);
    setValidation(res);
    if (fileName) {
      setImportedFileName(fileName);
    }
    setImportSuccessMessage(null);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      handleProcessRawJson(content, file.name);
    };
    reader.readAsText(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      handleProcessRawJson(content, file.name);
    };
    reader.readAsText(file);
  };

  const handleConfirmImport = () => {
    if (!validation || !validation.valid || validation.collections.length === 0)
      return;

    onImportCollections(validation.collections, importMode);
    const count = validation.collections.length;
    const courseCount = validation.totalCoursesCount;
    setImportSuccessMessage(
      `Successfully ${
        importMode === 'replace' ? 'replaced with' : 'imported'
      } ${count} collection${count === 1 ? '' : 's'} (${courseCount} courses total).`
    );

    if (onSelectCollection && validation.collections[0]) {
      onSelectCollection(validation.collections[0].id);
    }

    setTimeout(() => {
      onClose();
    }, 1400);
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div
        onClick={onClose}
        className="fixed inset-0 bg-zinc-950/55 backdrop-blur-xs animate-fade-in"
        aria-hidden="true"
      />

      <div className="min-h-full flex items-center justify-center p-4">
        <div className="relative w-full max-w-2xl bg-white dark:bg-[#111114] rounded-2xl shadow-2xl border border-zinc-200/90 dark:border-zinc-800 overflow-hidden animate-scale-in">
          {/* Header */}
          <div className="px-6 py-5 border-b border-zinc-200/75 dark:border-zinc-800/80 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                <FileJson className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-display text-lg font-semibold text-zinc-950 dark:text-white leading-tight">
                  Backup & Transfer Collections
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Export your curated syllabi to JSON or restore from a backup file
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 rounded-lg transition-colors"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Underline Tabs */}
          <div className="flex gap-6 px-6 border-b border-zinc-200/75 dark:border-zinc-800/80 bg-zinc-50/50 dark:bg-zinc-900/30">
            <button
              onClick={() => setActiveTab('export')}
              className={`relative flex items-center gap-2 py-3 text-[13px] transition-colors ${
                activeTab === 'export'
                  ? 'text-zinc-950 dark:text-white font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 font-medium'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Collections</span>
              <span className="font-mono text-[11px] text-indigo-600 dark:text-indigo-400 tabular-nums">
                {collections.length}
              </span>
              {activeTab === 'export' && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] bg-zinc-950 dark:bg-white rounded-full" />
              )}
            </button>

            <button
              onClick={() => setActiveTab('import')}
              className={`relative flex items-center gap-2 py-3 text-[13px] transition-colors ${
                activeTab === 'import'
                  ? 'text-zinc-950 dark:text-white font-semibold'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200 font-medium'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import Collections</span>
              {activeTab === 'import' && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] bg-zinc-950 dark:bg-white rounded-full" />
              )}
            </button>
          </div>

          {/* Body */}
          <div className="p-6">
            {activeTab === 'export' ? (
              <div className="space-y-5">
                {collections.length === 0 ? (
                  <div className="py-12 text-center">
                    <div className="w-11 h-11 mx-auto rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center text-zinc-400 mb-3">
                      <Folder className="w-5 h-5" />
                    </div>
                    <h4 className="text-sm font-semibold text-zinc-950 dark:text-white mb-1">
                      No Collections Created Yet
                    </h4>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto leading-relaxed">
                      Create collections in the sidebar or add courses from any course drawer to export your curriculum data.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Summary Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-50 dark:bg-zinc-900/60 px-4 py-3 rounded-xl border border-zinc-200/80 dark:border-zinc-800">
                      <div className="flex items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                        <span>
                          Selected:{' '}
                          <strong className="text-zinc-950 dark:text-white font-mono tabular-nums">
                            {selectedColIds.length}/{collections.length}
                          </strong>
                        </span>
                        <span className="text-zinc-300 dark:text-zinc-700">·</span>
                        <span>
                          Courses:{' '}
                          <strong className="text-zinc-950 dark:text-white font-mono tabular-nums">
                            {filteredExportCollections.reduce(
                              (acc, c) => acc + c.courseIds.length,
                              0
                            )}
                          </strong>
                        </span>
                      </div>
                      <button
                        onClick={handleSelectAll}
                        className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {selectedColIds.length === collections.length
                          ? 'Deselect All'
                          : 'Select All'}
                      </button>
                    </div>

                    {/* Checklist */}
                    <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                      {collections.map((col) => {
                        const isChecked = selectedColIds.includes(col.id);
                        return (
                          <div
                            key={col.id}
                            onClick={() => handleToggleSelectCol(col.id)}
                            className={`flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                              isChecked
                                ? 'bg-indigo-50/50 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40'
                                : 'bg-white dark:bg-zinc-900/40 border-zinc-200/80 dark:border-zinc-800 opacity-65 hover:opacity-100'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border transition-colors ${
                                  isChecked
                                    ? 'bg-indigo-600 border-indigo-600 text-white'
                                    : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950'
                                }`}
                              >
                                {isChecked && <Check className="w-3 h-3 stroke-[2.8]" />}
                              </span>
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-zinc-950 dark:text-white truncate">
                                  {col.name}
                                </div>
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                                  {col.description || 'No description provided'}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                                {col.courseIds.length}{' '}
                                {col.courseIds.length === 1 ? 'course' : 'courses'}
                              </span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  exportSingleCollectionToJSON(col);
                                }}
                                title="Export only this collection"
                                aria-label={`Export ${col.name}`}
                                className="p-1.5 rounded-lg text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Preview Accordion */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <button
                          type="button"
                          onClick={() => setShowJsonPreview(!showJsonPreview)}
                          className="font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white inline-flex items-center gap-1.5 transition-colors"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>
                            {showJsonPreview
                              ? 'Hide JSON Schema Preview'
                              : 'Preview Formatted JSON'}
                          </span>
                        </button>
                        <button
                          onClick={handleCopyExportJson}
                          disabled={filteredExportCollections.length === 0}
                          className="inline-flex items-center gap-1.5 font-semibold text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-40"
                        >
                          {copied ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                              <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy JSON</span>
                            </>
                          )}
                        </button>
                      </div>

                      {showJsonPreview && (
                        <pre className="p-3.5 bg-zinc-950 text-zinc-300 rounded-xl text-[11px] font-mono overflow-x-auto max-h-40 border border-zinc-800">
                          {JSON.stringify(
                            {
                              $schema:
                                'https://athenaeum.library/schemas/collections-v1.json',
                              version: 1,
                              exportedAt: new Date().toISOString(),
                              collectionCount: filteredExportCollections.length,
                              collections: filteredExportCollections,
                            },
                            null,
                            2
                          )}
                        </pre>
                      )}
                    </div>

                    {/* Export Footer */}
                    <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-zinc-200/75 dark:border-zinc-800/80">
                      <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleTriggerExport}
                        disabled={filteredExportCollections.length === 0}
                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-semibold rounded-xl transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          Download {filteredExportCollections.length} Collection
                          {filteredExportCollections.length === 1 ? '' : 's'} (.json)
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              /* TAB 2: IMPORT */
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center bg-zinc-100/80 dark:bg-zinc-900 p-0.5 rounded-lg border border-zinc-200/70 dark:border-zinc-800">
                    <button
                      type="button"
                      onClick={() => setImportInputType('file')}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                        importInputType === 'file'
                          ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      File Upload (.json)
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportInputType('text')}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                        importInputType === 'text'
                          ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      Paste Raw JSON
                    </button>
                  </div>

                  {validation && (
                    <button
                      onClick={() => {
                        setValidation(null);
                        setImportedFileName(null);
                        setRawPastedJson('');
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="text-xs text-zinc-500 hover:text-zinc-950 dark:hover:text-white inline-flex items-center gap-1 transition-colors"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Reset</span>
                    </button>
                  )}
                </div>

                {importInputType === 'file' ? (
                  <div
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`border border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all ${
                      isDragging
                        ? 'border-indigo-500 bg-indigo-50/50 dark:bg-indigo-500/10'
                        : 'border-zinc-300 dark:border-zinc-700 hover:border-indigo-400 dark:hover:border-indigo-500 bg-zinc-50/60 dark:bg-zinc-900/40'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                    <div className="w-11 h-11 mx-auto rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-center text-indigo-600 dark:text-indigo-400 mb-3">
                      <Upload className="w-5 h-5" />
                    </div>
                    <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 mb-1">
                      {importedFileName ? (
                        <span className="text-indigo-600 dark:text-indigo-400 font-mono">
                          Selected: {importedFileName}
                        </span>
                      ) : (
                        'Drop your collections JSON file here, or click to browse'
                      )}
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Supports Athenaeum export files, arrays of collections, or individual collection files
                    </p>
                  </div>
                ) : (
                  <textarea
                    value={rawPastedJson}
                    onChange={(e) => {
                      setRawPastedJson(e.target.value);
                      handleProcessRawJson(e.target.value, 'pasted-data.json');
                    }}
                    placeholder={`Paste JSON here, e.g.:\n{\n  "collections": [\n    {\n      "name": "Distributed Systems Mastery",\n      "courseIds": ["mit-6-824", "cs-162"]\n    }\n  ]\n}`}
                    rows={6}
                    className="w-full p-3.5 text-xs font-mono bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl text-zinc-950 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                  />
                )}

                {/* Validation Feedback & Strategy */}
                {validation && (
                  <div className="space-y-3.5">
                    {validation.valid ? (
                      <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-500/10 border border-emerald-200/80 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200 flex items-start gap-2.5 text-xs">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <div>
                          <span className="font-semibold">Valid Backup File:</span>{' '}
                          Detected{' '}
                          <strong className="font-mono tabular-nums">{validation.collections.length}</strong>{' '}
                          collection{validation.collections.length === 1 ? '' : 's'} with{' '}
                          <strong className="font-mono tabular-nums">{validation.totalCoursesCount}</strong>{' '}
                          unique course references.
                        </div>
                      </div>
                    ) : (
                      <div className="p-3.5 rounded-xl bg-rose-50/70 dark:bg-rose-500/10 border border-rose-200/80 dark:border-rose-500/30 text-rose-900 dark:text-rose-200 flex items-start gap-2.5 text-xs">
                        <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                        <div>
                          <span className="font-semibold">Invalid File:</span>{' '}
                          {validation.error}
                        </div>
                      </div>
                    )}

                    {validation.valid && validation.collections.length > 0 && (
                      <div className="space-y-3.5">
                        <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                          {validation.collections.map((col, idx) => (
                            <div
                              key={col.id || idx}
                              className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-zinc-950 dark:text-white truncate">
                                  {col.name}
                                </div>
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                                  {col.description || 'No description provided'}
                                </div>
                              </div>
                              <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 shrink-0 tabular-nums">
                                {col.courseIds.length}{' '}
                                {col.courseIds.length === 1 ? 'course' : 'courses'}
                              </span>
                            </div>
                          ))}
                        </div>

                        <div>
                          <label className="block text-[11px] font-mono uppercase tracking-wider text-zinc-400 dark:text-zinc-500 mb-2">
                            Import Strategy
                          </label>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <label
                              className={`p-3.5 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                                importMode === 'merge'
                                  ? 'bg-indigo-50/60 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40'
                                  : 'bg-white dark:bg-zinc-900/40 border-zinc-200/80 dark:border-zinc-800 opacity-75'
                              }`}
                            >
                              <input
                                type="radio"
                                name="importMode"
                                value="merge"
                                checked={importMode === 'merge'}
                                onChange={() => setImportMode('merge')}
                                className="mt-0.5 accent-indigo-600"
                              />
                              <div>
                                <div className="text-xs font-semibold text-zinc-950 dark:text-white">
                                  Merge with Existing
                                </div>
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                                  Preserves current collections and merges matching names.
                                </div>
                              </div>
                            </label>

                            <label
                              className={`p-3.5 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                                importMode === 'replace'
                                  ? 'bg-indigo-50/60 dark:bg-indigo-500/10 border-indigo-300 dark:border-indigo-500/40'
                                  : 'bg-white dark:bg-zinc-900/40 border-zinc-200/80 dark:border-zinc-800 opacity-75'
                              }`}
                            >
                              <input
                                type="radio"
                                name="importMode"
                                value="replace"
                                checked={importMode === 'replace'}
                                onChange={() => setImportMode('replace')}
                                className="mt-0.5 accent-indigo-600"
                              />
                              <div>
                                <div className="text-xs font-semibold text-zinc-950 dark:text-white">
                                  Replace All
                                </div>
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
                                  Overwrites all existing collections with this backup.
                                </div>
                              </div>
                            </label>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {importSuccessMessage && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-200 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>{importSuccessMessage}</span>
                  </div>
                )}

                {/* Import Footer */}
                <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-zinc-200/75 dark:border-zinc-800/80">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmImport}
                    disabled={!validation?.valid}
                    className="inline-flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-semibold rounded-xl transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      Import {validation?.collections.length || 0} Collection
                      {validation?.collections.length === 1 ? '' : 's'}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
