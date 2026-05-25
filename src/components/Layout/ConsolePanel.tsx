import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Terminal, Database, LineChart, Play, Download, Loader2, AlertCircle, Sparkles, Search, Filter, X } from 'lucide-react';
import duckDbService from '../../services/DuckDbService';
import type { TableMeta } from '../../services/DuckDbService';
import eventBus from '../../services/EventBus';
import agentManager from '../../services/AgentManager';
import VirtualTable from './VirtualTable';

interface ConsolePanelProps {
  selectedTable: string;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  width?: number;
}

export const ConsolePanel: React.FC<ConsolePanelProps> = ({ selectedTable, isOpen, setIsOpen, width = 384 }) => {
  const [activeTab, setActiveTab] = useState<'schema' | 'sql' | 'viz'>('schema');
  const [isMobile, setIsMobile] = useState(typeof window !== 'undefined' ? window.innerWidth < 768 : false);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  
  const [tables, setTables] = useState<TableMeta[]>([]);
  const [customSql, setCustomSql] = useState('');

  // SQL Execution states
  const [isExecuting, setIsExecuting] = useState(false);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [sqlResult, setSqlResult] = useState<{ headers: string[]; rows: any[]; durationMs: number } | null>(null);

  // Inspector states (replaces old preview states)
  const [inspectorRows, setInspectorRows] = useState<any[]>([]);
  const [inspectorHeaders, setInspectorHeaders] = useState<string[]>([]);
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [inspectorTotalCount, setInspectorTotalCount] = useState(0);

  // Inspector sorting
  const [inspectorSortCol, setInspectorSortCol] = useState<string | null>(null);
  const [inspectorSortDir, setInspectorSortDir] = useState<'asc' | 'desc'>('asc');

  // Inspector per-column filtering
  const [inspectorFilters, setInspectorFilters] = useState<Record<string, string>>({});
  const [showInspectorFilters, setShowInspectorFilters] = useState(false);

  // Inspector find & search
  const [inspectorSearch, setInspectorSearch] = useState('');
  const [showInspectorSearch, setShowInspectorSearch] = useState(false);

  // Debounce ref for filter queries
  const filterDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // AI SQL states
  const [aiPrompt, setAiPrompt] = useState('');
  const [isGeneratingSql, setIsGeneratingSql] = useState(false);

  // Column Visualizer Profile States
  const [colProfiles, setColProfiles] = useState<{[colName: string]: { avg?: number, min?: number, max?: number, categories?: {category: any, count: number}[] }}>({});

  // Create refs for state to avoid stale closures in event listeners
  const selectedTableRef = useRef(selectedTable);
  const inspectorSortColRef = useRef(inspectorSortCol);
  const inspectorSortDirRef = useRef(inspectorSortDir);
  const inspectorFiltersRef = useRef(inspectorFilters);

  useEffect(() => {
    selectedTableRef.current = selectedTable;
    inspectorSortColRef.current = inspectorSortCol;
    inspectorSortDirRef.current = inspectorSortDir;
    inspectorFiltersRef.current = inspectorFilters;
  }, [selectedTable, inspectorSortCol, inspectorSortDir, inspectorFilters]);

  useEffect(() => {
    const sync = () => {
      const active = duckDbService.getActiveTables();
      setTables(active);
      if (selectedTableRef.current) {
        fetchInspectorData(
          selectedTableRef.current,
          inspectorSortColRef.current,
          inspectorSortDirRef.current,
          inspectorFiltersRef.current
        );
      }
    };

    sync();
    const unsubTables = eventBus.on('TABLES_UPDATED', sync);
    
    // Automatically load worksheet template when table is imported
    const unsubImport = eventBus.on('TABLE_IMPORTED', (tableName: string) => {
      setCustomSql(`SELECT * FROM ${tableName} LIMIT 10;`);
    });

    return () => {
      unsubTables();
      unsubImport();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update default SQL editor state on table selection change
  useEffect(() => {
    if (selectedTable) {
      setCustomSql(`SELECT * FROM ${selectedTable} LIMIT 10;`);
    }
  }, [selectedTable]);

  // Reset inspector state when table changes
  useEffect(() => {
    setInspectorSortCol(null);
    setInspectorSortDir('asc');
    setInspectorFilters({});
    setInspectorSearch('');
    setShowInspectorSearch(false);
    setShowInspectorFilters(false);
  }, [selectedTable]);

  const activeTableMeta = tables.find((t) => t.name === selectedTable);

  // ─── Inspector data fetcher (DuckDB-backed sort + filter) ───
  const fetchInspectorData = useCallback(async (
    table: string,
    sortCol: string | null,
    sortDir: 'asc' | 'desc',
    filters: Record<string, string>,
  ) => {
    setInspectorLoading(true);
    setInspectorError(null);

    try {
      // Get total count first (unfiltered)
      const countResult = await duckDbService.query(`SELECT COUNT(*) as cnt FROM ${table};`);
      const totalCount = Number(countResult.rows[0]?.cnt ?? 0);
      setInspectorTotalCount(totalCount);

      // Build WHERE clause from active filters
      const whereClauses: string[] = [];
      for (const [col, val] of Object.entries(filters)) {
        if (val.trim()) {
          // Escape single quotes in filter value
          const escaped = val.replace(/'/g, "''");
          whereClauses.push(`CAST("${col}" AS VARCHAR) ILIKE '%${escaped}%'`);
        }
      }
      const whereStr = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      // Build ORDER BY
      const orderStr = sortCol ? `ORDER BY "${sortCol}" ${sortDir.toUpperCase()}` : '';

      const sql = `SELECT * FROM ${table} ${whereStr} ${orderStr};`;
      const { rows } = await duckDbService.query(sql);

      if (rows.length > 0) {
        setInspectorHeaders(Object.keys(rows[0]));
        setInspectorRows(rows);
      } else {
        setInspectorHeaders([]);
        setInspectorRows([]);
      }
    } catch (err: any) {
      setInspectorError(err.message || String(err));
    } finally {
      setInspectorLoading(false);
    }
  }, []);

  // Trigger inspector fetch on table/sort/filter changes
  useEffect(() => {
    if (!selectedTable) return;
    fetchInspectorData(selectedTable, inspectorSortCol, inspectorSortDir, inspectorFilters);
  }, [selectedTable, inspectorSortCol, inspectorSortDir, fetchInspectorData]);

  // Debounced filter refetch
  useEffect(() => {
    if (!selectedTable) return;
    if (filterDebounceRef.current) clearTimeout(filterDebounceRef.current);
    filterDebounceRef.current = setTimeout(() => {
      fetchInspectorData(selectedTable, inspectorSortCol, inspectorSortDir, inspectorFilters);
    }, 300);
    return () => {
      if (filterDebounceRef.current) clearTimeout(filterDebounceRef.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorFilters]);

  // Sort handler
  const handleInspectorSort = useCallback((col: string) => {
    setInspectorSortCol(prev => {
      if (prev === col) {
        // Toggle direction
        setInspectorSortDir(d => d === 'asc' ? 'desc' : 'asc');
        return col;
      }
      setInspectorSortDir('asc');
      return col;
    });
  }, []);

  // Filter handler
  const handleInspectorFilter = useCallback((col: string, value: string) => {
    setInspectorFilters(prev => ({ ...prev, [col]: value }));
  }, []);

  // Keyboard shortcut for search (Ctrl+F when Inspector is active)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (activeTab === 'schema' && (e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        setShowInspectorSearch(true);
      }
      if (e.key === 'Escape') {
        setShowInspectorSearch(false);
        setInspectorSearch('');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab]);

  // Dynamic Visualizer Profile compiler
  useEffect(() => {
    if (activeTab !== 'viz' || !selectedTable || !activeTableMeta) return;
    let active = true;
    const loadProfiles = async () => {
      const profiles: typeof colProfiles = {};
      for (const col of activeTableMeta.columns) {
        const isNum = ['DOUBLE', 'FLOAT', 'INTEGER', 'BIGINT', 'DECIMAL', 'HUGEINT'].includes(col.type.toUpperCase());
        try {
          if (isNum) {
            const { rows } = await duckDbService.query(`SELECT AVG("${col.name}") as avg, MIN("${col.name}") as min, MAX("${col.name}") as max FROM ${selectedTable};`);
            if (rows.length > 0) {
              profiles[col.name] = {
                avg: rows[0].avg !== null ? Number(rows[0].avg) : undefined,
                min: rows[0].min !== null ? Number(rows[0].min) : undefined,
                max: rows[0].max !== null ? Number(rows[0].max) : undefined,
              };
            }
          } else {
            const { rows } = await duckDbService.query(`SELECT "${col.name}" as category, COUNT(*) as count FROM ${selectedTable} GROUP BY 1 ORDER BY 2 DESC LIMIT 5;`);
            profiles[col.name] = {
              categories: rows.map(r => ({
                category: r.category === null ? 'NULL' : String(r.category),
                count: Number(r.count),
              })),
            };
          }
        } catch (err) {
          console.warn(`Failed to profile column ${col.name}:`, err);
        }
      }
      if (active) {
        setColProfiles(profiles);
      }
    };
    loadProfiles();
    return () => { active = false; };
  }, [selectedTable, activeTab, activeTableMeta]);

  const handleGenerateSql = async () => {
    if (!aiPrompt.trim() || !selectedTable) return;
    setIsGeneratingSql(true);
    try {
      const colsStr = activeTableMeta?.columns.map(c => ` - ${c.name}: ${c.type}`).join('\n') || '';
      const generated = await agentManager.generateSqlFromPrompt(selectedTable, colsStr, aiPrompt);
      setCustomSql(generated);
      setAiPrompt('');
    } catch (err: any) {
      alert(err.message || String(err));
    } finally {
      setIsGeneratingSql(false);
    }
  };

  const handleRunSql = async () => {
    if (!customSql.trim()) return;
    setIsExecuting(true);
    setSqlError(null);
    setSqlResult(null);

    try {
      const { rows, durationMs } = await duckDbService.query(customSql);
      
      // Refresh metadata cache in case the query made changes (DML/DDL)
      await duckDbService.refreshAllTablesMetadata();

      if (rows.length > 0) {
        setSqlResult({
          headers: Object.keys(rows[0]),
          rows,
          durationMs,
        });
      } else {
        setSqlResult({
          headers: [],
          rows: [],
          durationMs,
        });
        setSqlError('Query executed successfully but returned 0 results.');
      }
    } catch (err: any) {
      setSqlError(err.message || String(err));
    } finally {
      setIsExecuting(false);
    }
  };

  const handleExportCsv = () => {
    if (!sqlResult || sqlResult.rows.length === 0) return;
    
    const headers = sqlResult.headers.join(',');
    const rows = sqlResult.rows.map(row => 
      sqlResult.headers.map(h => {
        const val = row[h];
        if (val === null || val === undefined) return '';
        const str = String(val).replace(/"/g, '""');
        return str.includes(',') || str.includes('\n') || str.includes('"') ? `"${str}"` : str;
      }).join(',')
    );

    const blob = new Blob([[headers, ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `duckdb_query_result_${Date.now()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // Count active filters for badge
  const activeFilterCount = Object.values(inspectorFilters).filter(v => v.trim()).length;

  const panelWidth = isMobile ? '100%' : (isOpen ? width : 0);

  return (
    <div 
      className={`fixed md:relative right-0 top-0 h-full bg-white dark:bg-slate-950/90 md:bg-white md:dark:bg-slate-950/70 border-l border-slate-200 dark:border-slate-900 flex flex-col select-none z-50 md:z-10 transition-[transform,opacity] duration-300 ease-out shadow-xl ${
        isOpen 
          ? 'translate-x-0 opacity-100' 
          : 'translate-x-full opacity-0 pointer-events-none md:hidden w-0 border-l-0'
      }`}
      style={{
        width: panelWidth,
        minWidth: panelWidth,
        maxWidth: isMobile ? '100%' : panelWidth
      }}
    >
      {/* Tabs list with mobile close button */}
      <div className="flex border-b border-slate-100 dark:border-slate-900/60 bg-transparent p-2 gap-1.5 items-center justify-between">
        <div className="flex gap-1 flex-1">
          {(['schema', 'sql', 'viz'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`flex-1 py-2 text-[9.5px] font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all duration-150 ${
                activeTab === tab
                  ? 'text-brand-650 dark:text-brand-400 font-bold border-b-2 border-brand-500 rounded-none bg-transparent'
                  : 'text-slate-500 dark:text-slate-455 hover:text-slate-800 dark:hover:text-slate-300 font-medium'
              }`}
            >
              {tab === 'schema' && <Database className="w-3 h-3" />}
              {tab === 'sql' && <Terminal className="w-3 h-3" />}
              {tab === 'viz' && <LineChart className="w-3 h-3" />}
              {tab === 'schema' ? 'Inspector' : tab === 'sql' ? 'Worksheet' : 'Visualizer'}
            </button>
          ))}
        </div>

        {/* Mobile close button inside panel using Right Collapser Icon custom inline SVG */}
        <button
          onClick={() => setIsOpen(false)}
          className="md:hidden p-1.5 hover:bg-slate-100 dark:hover:bg-slate-900 border border-slate-200 dark:border-slate-850 rounded-lg text-slate-500 hover:text-slate-855 transition-all flex-shrink-0"
          title="Close Panel"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round" className="opacity-80">
            <rect width="18" height="18" x="3" y="3" rx="2.5" />
            <path d="M15 3v18" />
          </svg>
        </button>
      </div>

      {/* Primary Tab content panel */}
      <div className="flex-1 overflow-hidden p-0 flex flex-col min-h-0 bg-slate-50/20 dark:bg-slate-955/20">
        
        {/* Tab 1: Inspector (Full virtual-scrolling table with sort/filter/search) */}
        {activeTab === 'schema' && (
          <div className="flex-1 flex flex-col min-h-0">
            {selectedTable ? (
              <div className="flex flex-col flex-1 min-h-0">
                {/* Inspector toolbar */}
                <div className="flex-shrink-0 px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white/70 dark:bg-slate-950/50 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-xs text-slate-700 dark:text-slate-200">
                        <span className="font-mono text-brand-650 dark:text-brand-400">{selectedTable}</span>
                      </p>
                      <p className="text-[9px] text-slate-500 dark:text-slate-500 font-medium">
                        {inspectorTotalCount.toLocaleString()} total rows · {inspectorHeaders.length} columns
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {/* Filter toggle */}
                      <button
                        onClick={() => setShowInspectorFilters(p => !p)}
                        className={`p-1.5 rounded-lg border text-[9px] font-bold transition-all flex items-center gap-1 ${
                          showInspectorFilters || activeFilterCount > 0
                            ? 'bg-brand-50 dark:bg-brand-950/20 border-brand-200 dark:border-brand-500/20 text-brand-600 dark:text-brand-400'
                            : 'border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                        }`}
                        title="Toggle column filters"
                      >
                        <Filter className="w-3 h-3" />
                        {activeFilterCount > 0 && (
                          <span className="bg-brand-600 text-white text-[8px] w-3.5 h-3.5 rounded-full flex items-center justify-center font-bold">{activeFilterCount}</span>
                        )}
                      </button>
                      {/* Search toggle */}
                      <button
                        onClick={() => {
                          setShowInspectorSearch(p => !p);
                          if (showInspectorSearch) setInspectorSearch('');
                        }}
                        className={`p-1.5 rounded-lg border text-[9px] font-bold transition-all ${
                          showInspectorSearch
                            ? 'bg-yellow-50 dark:bg-yellow-950/20 border-yellow-300 dark:border-yellow-500/20 text-yellow-600 dark:text-yellow-400'
                            : 'border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900'
                        }`}
                        title="Find in table (Ctrl+F)"
                      >
                        <Search className="w-3 h-3" />
                      </button>
                      {/* Clear all filters */}
                      {(activeFilterCount > 0 || inspectorSearch) && (
                        <button
                          onClick={() => {
                            setInspectorFilters({});
                            setInspectorSearch('');
                            setShowInspectorSearch(false);
                          }}
                          className="p-1.5 rounded-lg border border-red-200 dark:border-red-500/20 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 transition-all"
                          title="Clear all filters & search"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Search bar (collapsible) */}
                  {showInspectorSearch && (
                    <div className="flex items-center gap-1.5 animate-in slide-in-from-top-1">
                      <div className="relative flex-1">
                        <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-slate-400" />
                        <input
                          type="text"
                          value={inspectorSearch}
                          onChange={(e) => setInspectorSearch(e.target.value)}
                          placeholder="Find in table…"
                          autoFocus
                          className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 rounded-lg pl-7 pr-2.5 py-1.5 outline-none focus:border-yellow-400 dark:focus:border-yellow-500 placeholder:text-slate-400"
                        />
                      </div>
                      <button
                        onClick={() => { setShowInspectorSearch(false); setInspectorSearch(''); }}
                        className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Table area */}
                {inspectorLoading ? (
                  <div className="flex-1 flex flex-col items-center justify-center py-10">
                    <Loader2 className="w-6 h-6 animate-spin text-brand-500" />
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-2">Loading table data...</span>
                  </div>
                ) : inspectorError ? (
                  <div className="p-3 m-3 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-500/15 text-red-650 dark:text-red-400 rounded-xl text-xs">
                    <p className="font-bold">Failed to load data:</p>
                    <p className="font-mono mt-1 text-[10px]">{inspectorError}</p>
                  </div>
                ) : inspectorRows.length > 0 ? (
                  <VirtualTable
                    headers={inspectorHeaders}
                    rows={inspectorRows}
                    totalRowCount={inspectorTotalCount}
                    height="100%"
                    sortColumn={inspectorSortCol}
                    sortDirection={inspectorSortDir}
                    onSort={handleInspectorSort}
                    searchTerm={inspectorSearch}
                    filters={inspectorFilters}
                    onFilterChange={handleInspectorFilter}
                    showFilters={showInspectorFilters}
                    showRowNumbers={true}
                    className="flex-1 rounded-none border-0 border-t-0"
                  />
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs text-slate-500">
                    {activeFilterCount > 0 ? 'No rows match the current filters.' : 'Table is empty.'}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs text-slate-500">
                No active table selected. Upload database files in Ingestion.
              </div>
            )}
          </div>
        )}

        {/* Tab 2: SQL Worksheet (with AI prompt generator) */}
        {activeTab === 'sql' && (
          <div className="flex-1 flex flex-col min-h-0 space-y-3.5 p-4">
            {/* AI prompt SQL query builder box */}
            {selectedTable && (
              <div className="p-3 bg-brand-50/30 dark:bg-brand-950/10 border border-brand-100/80 dark:border-brand-500/10 rounded-xl space-y-2 text-xs">
                <div className="flex items-center gap-1.5 font-bold text-brand-650 dark:text-brand-400">
                  <Sparkles className="w-3.5 h-3.5 animate-pulse" />
                  <span>AI Worksheet Assistant</span>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="e.g. show entries where price is above 50 sorted by rating"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleGenerateSql(); }}
                    className="flex-1 bg-white dark:bg-slate-955 border border-slate-200 dark:border-slate-855 text-slate-855 dark:text-slate-200 text-xs rounded-lg px-2.5 py-1.5 outline-none focus:border-brand-500"
                    disabled={isGeneratingSql}
                  />
                  <button
                    onClick={handleGenerateSql}
                    disabled={isGeneratingSql || !aiPrompt.trim()}
                    className="px-3 bg-brand-650 hover:bg-brand-700 disabled:bg-brand-800/60 text-white rounded-lg font-bold text-[10px] uppercase transition-all shadow-xs flex items-center gap-1"
                  >
                    {isGeneratingSql ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                    <span>Write SQL</span>
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5 flex-1 flex flex-col min-h-[140px]">
              <label className="text-[9px] font-bold text-slate-500 dark:text-slate-600 uppercase tracking-widest flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-brand-500 dark:text-brand-400" />
                Raw SQL Query
              </label>
              
              <textarea
                value={customSql}
                onChange={(e) => setCustomSql(e.target.value)}
                placeholder="SELECT * FROM table_name LIMIT 10;"
                className="w-full flex-1 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-855 text-slate-855 dark:text-slate-200 text-xs rounded-xl p-3 font-mono outline-none resize-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500/25 shadow-xs"
              />
            </div>

            <div className="flex justify-end">
              <button
                onClick={handleRunSql}
                disabled={isExecuting || !customSql.trim()}
                className="px-4 py-2 bg-brand-650 hover:bg-brand-600 disabled:bg-brand-700/50 text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-md shadow-brand-600/10"
              >
                {isExecuting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                Run Worksheet SQL
              </button>
            </div>

            {sqlError && (
              <div className="flex gap-2.5 p-3 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-500/15 text-red-650 dark:text-red-400 rounded-xl text-xs font-medium">
                <AlertCircle className="w-4.5 h-4.5 flex-shrink-0" />
                <p>{sqlError}</p>
              </div>
            )}

            {sqlResult && (
              <div className="space-y-2 flex-1 flex flex-col min-h-0 border-t border-slate-200 dark:border-slate-900/80 pt-4">
                <div className="flex justify-between items-center text-[10px] font-semibold text-slate-500">
                  <span className="font-mono">Compiled in: {sqlResult.durationMs}ms · {sqlResult.rows.length.toLocaleString()} rows</span>
                  {sqlResult.rows.length > 0 && (
                    <button
                      onClick={handleExportCsv}
                      className="text-brand-650 dark:text-brand-400 hover:text-brand-500 dark:hover:text-brand-300 font-semibold flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      Export CSV
                    </button>
                  )}
                </div>

                {sqlResult.rows.length > 0 ? (
                  <VirtualTable
                    headers={sqlResult.headers}
                    rows={sqlResult.rows}
                    totalRowCount={sqlResult.rows.length}
                    height="220px"
                    showRowNumbers={false}
                    className="rounded-lg"
                  />
                ) : (
                  !sqlError && (
                    <div className="py-8 text-center text-slate-550 text-xs font-semibold">
                      Empty Result Grid
                    </div>
                  )
                )}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Sandbox Visualizer (dynamic columns-profiler) */}
        {activeTab === 'viz' && (
          <div className="flex-1 flex flex-col min-h-0 space-y-4 p-4 overflow-y-auto">
            {activeTableMeta ? (
              <div className="space-y-4 flex flex-col flex-1 min-h-0">
                <div className="bg-slate-50 dark:bg-slate-900/15 border border-slate-200 dark:border-slate-855 p-3 rounded-xl text-xs space-y-1 shadow-xs">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">Table: <span className="font-mono text-brand-650 dark:text-brand-400">{activeTableMeta.name}</span></p>
                  <p className="text-slate-505 dark:text-slate-400 font-medium">Column-specific aggregates queried locally via DuckDB.</p>
                </div>

                <span className="text-[9px] font-bold text-slate-500 dark:text-slate-600 uppercase tracking-widest block">
                  Column Profiler Insights
                </span>

                <div className="flex-1 overflow-y-auto space-y-4 pr-1">
                  {activeTableMeta.columns.map((c) => {
                    const profile = colProfiles[c.name];
                    const isNum = ['DOUBLE', 'FLOAT', 'INTEGER', 'BIGINT', 'DECIMAL', 'HUGEINT'].includes(c.type.toUpperCase());
                    
                    return (
                      <div key={c.name} className="p-3 border border-slate-200 dark:border-slate-855 rounded-xl bg-white dark:bg-slate-955/40 space-y-3 text-xs shadow-xs">
                        <div className="flex justify-between items-center font-mono">
                          <span className="text-slate-750 dark:text-slate-350 font-bold">{c.name}</span>
                          <span className="text-[9px] text-slate-500 dark:text-slate-550 bg-slate-50 dark:bg-slate-950 px-1.5 py-0.5 rounded border border-slate-150 dark:border-slate-900">{c.type.toLowerCase()}</span>
                        </div>
                        
                        {!profile ? (
                          <div className="flex items-center gap-1.5 text-[9px] text-slate-400">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Computing metrics...</span>
                          </div>
                        ) : isNum ? (
                          // Numerical Column Profile (Avg, Min, Max cards + Relative Dial Slider)
                          <div className="space-y-2">
                            <div className="grid grid-cols-3 gap-2">
                              <div className="p-1.5 bg-slate-50 dark:bg-slate-950/60 border border-slate-150 dark:border-slate-900 rounded-lg text-center">
                                <p className="text-[8px] text-slate-500 uppercase font-semibold">Min</p>
                                <p className="text-[10px] font-bold text-slate-700 dark:text-slate-300 font-mono truncate">{profile.min !== undefined ? profile.min.toLocaleString() : 'N/A'}</p>
                              </div>
                              <div className="p-1.5 bg-brand-50/30 dark:bg-brand-950/20 border border-brand-100/50 dark:border-brand-500/10 rounded-lg text-center">
                                <p className="text-[8px] text-brand-500 uppercase font-semibold">Average</p>
                                <p className="text-[10px] font-bold text-brand-650 dark:text-brand-400 font-mono truncate">{profile.avg !== undefined ? profile.avg.toLocaleString(undefined, { maximumFractionDigits: 2 }) : 'N/A'}</p>
                              </div>
                              <div className="p-1.5 bg-slate-50 dark:bg-slate-950/60 border border-slate-150 dark:border-slate-900 rounded-lg text-center">
                                <p className="text-[8px] text-slate-500 uppercase font-semibold">Max</p>
                                <p className="text-[10px] font-bold text-slate-700 dark:text-slate-300 font-mono truncate">{profile.max !== undefined ? profile.max.toLocaleString() : 'N/A'}</p>
                              </div>
                            </div>

                            {/* Relative Distribution Gauge */}
                            {profile.min !== undefined && profile.max !== undefined && profile.avg !== undefined && profile.max !== profile.min && (
                              <div className="space-y-1 pt-1 select-none">
                                <div className="flex justify-between text-[8px] text-slate-400 font-bold uppercase tracking-wider">
                                  <span>Outlier Bound</span>
                                  <span>Avg Relative Position</span>
                                </div>
                                <div className="w-full bg-slate-100 dark:bg-slate-950 rounded-full h-1.5 border border-slate-150 dark:border-slate-900 overflow-hidden relative">
                                  <div 
                                    className="bg-brand-600 h-full rounded-full transition-all duration-300" 
                                    style={{ width: `${Math.max(0, Math.min(100, ((profile.avg - profile.min) / (profile.max - profile.min)) * 100))}%` }}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          // Categorical Column Profile (Top 5 SVG Horizontal Bar Chart)
                          <div className="space-y-2">
                            <p className="text-[8px] text-slate-500 dark:text-slate-550 uppercase font-bold tracking-wider">Top 5 Category Distribution:</p>
                            {profile.categories && profile.categories.length > 0 ? (
                              <div className="space-y-1.5">
                                {profile.categories.map((cat, idx) => {
                                  const maxCount = profile.categories ? profile.categories[0].count : 1;
                                  const ratio = (cat.count / maxCount) * 100;
                                  
                                  return (
                                    <div key={idx} className="space-y-0.5">
                                      <div className="flex justify-between text-[9px] font-medium font-mono text-slate-655 dark:text-slate-400">
                                        <span className="truncate max-w-[150px]">{cat.category}</span>
                                        <span>{cat.count.toLocaleString()} rows</span>
                                      </div>
                                      <div className="w-full bg-slate-100 dark:bg-slate-955 rounded-md h-2 border border-slate-150 dark:border-slate-900 overflow-hidden relative">
                                        <div 
                                          className="bg-gradient-to-r from-brand-600 to-purple-500 h-full rounded-r-sm transition-all duration-500" 
                                          style={{ width: `${ratio}%` }}
                                        />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <p className="text-[10px] text-slate-455 italic">All values are NULL or Empty.</p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center p-8 text-center text-xs text-slate-500 h-full">
                No active table selected. Upload database files in Ingestion.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ConsolePanel;
