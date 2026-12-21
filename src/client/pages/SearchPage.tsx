import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, Loader2, AlertCircle, ChevronLeft, ChevronRight } from 'lucide-react';
import { fetchGlobalSearch } from '../services/api';

export const SearchPage: React.FC = () => {
  const [rawInput, setRawInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [domain, setDomain] = useState<'all' | 'patients' | 'doctors' | 'medicines'>('all');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(rawInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [rawInput]);

  const searchQuery = useQuery({
    queryKey: ['global-search', debouncedQuery, domain, sortOrder, page],
    queryFn: () => fetchGlobalSearch({ q: debouncedQuery, domain, sortOrder, page, limit: 10 }),
  });

  const results = searchQuery.data?.results || {};

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm space-y-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Search className="h-6 w-6 text-teal-600" />
            Global Search
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Server-side, tenant-isolated, role-filtered search across patients, doctors, and
            medicines.
          </p>
        </div>

        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
            <input
              type="text"
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              placeholder="Search by name, MRN, specialization, or medicine..."
              className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          <select
            value={domain}
            onChange={(e) => {
              setDomain(e.target.value as any);
              setPage(1);
            }}
            className="px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
          >
            <option value="all">All Permitted Domains</option>
            <option value="patients">Patients</option>
            <option value="doctors">Doctors</option>
            <option value="medicines">Medicines</option>
          </select>

          <select
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value as 'asc' | 'desc')}
            className="px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
          >
            <option value="asc">Sort A–Z</option>
            <option value="desc">Sort Z–A</option>
          </select>
        </div>
      </div>

      {searchQuery.isLoading ? (
        <div className="bg-white rounded-xl p-8 border border-slate-200 flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-teal-600" /> Searching records...
        </div>
      ) : searchQuery.isError ? (
        <div className="bg-rose-50 rounded-xl p-4 border border-rose-200 flex items-center gap-2 text-sm text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {(searchQuery.error as Error).message}
        </div>
      ) : (
        <div className="space-y-6">
          {results.patients && (
            <ResultSection
              title="Patients"
              items={results.patients.items}
              renderItem={(p: any) => (
                <div className="flex justify-between text-sm">
                  <span className="font-medium text-slate-900">
                    {p.firstName} {p.lastName}
                  </span>
                  <span className="text-xs text-slate-500 font-mono">{p.mrn}</span>
                </div>
              )}
            />
          )}

          {results.doctors && (
            <ResultSection
              title="Doctors"
              items={results.doctors.items}
              renderItem={(d: any) => (
                <div className="flex justify-between text-sm">
                  <span className="font-medium text-slate-900">{d.specialization}</span>
                  <span className="text-xs text-slate-500">${d.consultationFee || 0} fee</span>
                </div>
              )}
            />
          )}

          {results.medicines && (
            <ResultSection
              title="Medicines"
              items={results.medicines.items}
              renderItem={(m: any) => (
                <div className="flex justify-between text-sm">
                  <span className="font-medium text-slate-900">
                    {m.name} {m.strength || ''}
                  </span>
                  <span className="text-xs text-slate-500">
                    {m.form}
                    {m.availableStock !== undefined ? ` • Stock: ${m.availableStock}` : ''}
                  </span>
                </div>
              )}
            />
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium bg-white disabled:opacity-50"
            >
              <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Previous
            </button>
            <span className="text-xs text-slate-500 px-2">Page {page}</span>
            <button
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium bg-white"
            >
              Next <ChevronRight className="h-3.5 w-3.5 ml-1" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

const ResultSection: React.FC<{
  title: string;
  items: any[];
  renderItem: (item: any) => React.ReactNode;
}> = ({ title, items, renderItem }) => (
  <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm">
    <h2 className="text-sm font-semibold text-slate-900 mb-3">
      {title} ({items.length})
    </h2>
    {items.length ? (
      <ul className="divide-y divide-slate-100">
        {items.map((item, idx) => (
          <li key={item._id || idx} className="py-2.5">
            {renderItem(item)}
          </li>
        ))}
      </ul>
    ) : (
      <p className="text-xs text-slate-500">No matching {title.toLowerCase()} found.</p>
    )}
  </div>
);
