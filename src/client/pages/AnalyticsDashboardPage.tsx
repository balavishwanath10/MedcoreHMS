import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { BarChart3, AlertCircle, Loader2, Activity } from 'lucide-react';
import {
  fetchAnalyticsDashboard,
  fetchAppointmentAnalytics,
  fetchRevenueAnalytics,
} from '../services/api';

export const AnalyticsDashboardPage: React.FC = () => {
  const dashboardQuery = useQuery({
    queryKey: ['analytics', 'dashboard'],
    queryFn: fetchAnalyticsDashboard,
  });

  const appointmentsQuery = useQuery({
    queryKey: ['analytics', 'appointments'],
    queryFn: fetchAppointmentAnalytics,
    retry: false,
  });

  const revenueQuery = useQuery({
    queryKey: ['analytics', 'revenue'],
    queryFn: fetchRevenueAnalytics,
    retry: false,
  });

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <BarChart3 className="h-6 w-6 text-teal-600" />
            Role-Specific Dashboard & Analytics
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Live hospital metrics and trends calculated strictly from persisted records.
          </p>
        </div>
        {dashboardQuery.data?.role && (
          <span className="px-3 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200">
            Role: {dashboardQuery.data.role}
          </span>
        )}
      </div>

      {dashboardQuery.isLoading ? (
        <div className="bg-white rounded-xl p-8 border border-slate-200 flex items-center justify-center gap-2 text-slate-500 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-teal-600" /> Loading role metrics...
        </div>
      ) : dashboardQuery.isError ? (
        <div className="bg-rose-50 rounded-xl p-4 border border-rose-200 flex items-center gap-2 text-rose-700 text-sm">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {(dashboardQuery.error as Error).message}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Object.entries(dashboardQuery.data?.metrics || {}).map(([key, value]) => (
            <div key={key} className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {key.replace(/([A-Z])/g, ' $1').trim()}
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-2">{String(value)}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900 mb-4 flex items-center gap-2">
            <Activity className="h-4 w-4 text-teal-600" /> Appointment Volume (Last 7 Days)
          </h2>
          {appointmentsQuery.isLoading ? (
            <p className="text-xs text-slate-500 py-10 text-center">Loading chart...</p>
          ) : appointmentsQuery.isError ? (
            <p className="text-xs text-slate-500 py-10 text-center">
              Appointment analytics unavailable for your role.
            </p>
          ) : appointmentsQuery.data?.series?.length ? (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={appointmentsQuery.data.series}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#0d9488" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-xs text-slate-500 py-10 text-center">
              No appointment data recorded in this date range.
            </p>
          )}
        </div>

        <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900 mb-4">Revenue Trend</h2>
          {revenueQuery.isLoading ? (
            <p className="text-xs text-slate-500 py-10 text-center">Loading chart...</p>
          ) : revenueQuery.isError ? (
            <p className="text-xs text-slate-500 py-10 text-center">
              Revenue analytics unavailable for your role.
            </p>
          ) : revenueQuery.data?.series?.length ? (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={revenueQuery.data.series}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Line type="monotone" dataKey="amount" stroke="#0f766e" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="text-xs text-slate-500 py-10 text-center">
              No verified payment transactions recorded in this date range.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
