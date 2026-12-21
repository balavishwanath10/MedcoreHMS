import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  LayoutDashboard,
  Calendar,
  FileText,
  Pill,
  FlaskConical,
  CreditCard,
  User,
  Download,
  AlertCircle,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import {
  fetchPatientPortalDashboard,
  fetchPatientPortalAppointments,
  fetchPatientPortalMedicalRecords,
  fetchPatientPortalPrescriptions,
  fetchPatientPortalLabReports,
  fetchPatientPortalInvoices,
  fetchPatientPortalProfile,
  updatePatientPortalProfile,
  initiatePatientPortalPayment,
  downloadPrescriptionPdfBlob,
} from '../services/api';

type PortalTab =
  'overview' | 'appointments' | 'records' | 'prescriptions' | 'labs' | 'billing' | 'profile';

export const PatientPortalPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<PortalTab>('overview');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [profileForm, setProfileForm] = useState<{
    phone: string;
    email: string;
    bloodGroup: string;
  } | null>(null);
  const queryClient = useQueryClient();

  const dashboardQuery = useQuery({
    queryKey: ['patient-portal', 'dashboard'],
    queryFn: fetchPatientPortalDashboard,
    enabled: activeTab === 'overview',
  });

  const appointmentsQuery = useQuery({
    queryKey: ['patient-portal', 'appointments'],
    queryFn: fetchPatientPortalAppointments,
    enabled: activeTab === 'appointments',
  });

  const recordsQuery = useQuery({
    queryKey: ['patient-portal', 'records'],
    queryFn: fetchPatientPortalMedicalRecords,
    enabled: activeTab === 'records',
  });

  const prescriptionsQuery = useQuery({
    queryKey: ['patient-portal', 'prescriptions'],
    queryFn: fetchPatientPortalPrescriptions,
    enabled: activeTab === 'prescriptions',
  });

  const labsQuery = useQuery({
    queryKey: ['patient-portal', 'labs'],
    queryFn: fetchPatientPortalLabReports,
    enabled: activeTab === 'labs',
  });

  const invoicesQuery = useQuery({
    queryKey: ['patient-portal', 'invoices'],
    queryFn: fetchPatientPortalInvoices,
    enabled: activeTab === 'billing',
  });

  const profileQuery = useQuery({
    queryKey: ['patient-portal', 'profile'],
    queryFn: fetchPatientPortalProfile,
    enabled: activeTab === 'profile',
  });

  const updateProfileMutation = useMutation({
    mutationFn: updatePatientPortalProfile,
    onSuccess: () => {
      setFeedback({ type: 'success', text: 'Profile updated successfully.' });
      queryClient.invalidateQueries({ queryKey: ['patient-portal', 'profile'] });
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const initiatePaymentMutation = useMutation({
    mutationFn: ({
      invoiceId,
      amount,
      paymentMethod,
    }: {
      invoiceId: string;
      amount: number;
      paymentMethod: 'STRIPE' | 'RAZORPAY';
    }) => initiatePatientPortalPayment(invoiceId, { amount, paymentMethod, currency: 'USD' }),
    onSuccess: (data) => {
      setFeedback({
        type: 'success',
        text:
          data?.message ||
          'Payment intent recorded in PENDING state. Awaiting verified gateway webhook.',
      });
      queryClient.invalidateQueries({ queryKey: ['patient-portal', 'invoices'] });
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const handleDownloadPdf = async (prescriptionId: string) => {
    try {
      setFeedback(null);
      const blob = await downloadPrescriptionPdfBlob(prescriptionId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `prescription-${prescriptionId}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Failed to download prescription PDF' });
    }
  };

  const tabs: Array<{ id: PortalTab; label: string; icon: React.ComponentType<any> }> = [
    { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'appointments', label: 'My Appointments', icon: Calendar },
    { id: 'records', label: 'Medical Records', icon: FileText },
    { id: 'prescriptions', label: 'Prescriptions', icon: Pill },
    { id: 'labs', label: 'Lab Reports', icon: FlaskConical },
    { id: 'billing', label: 'Billing & Payments', icon: CreditCard },
    { id: 'profile', label: 'Profile', icon: User },
  ];

  const currentProfile = profileQuery.data?.profile;
  const effectiveProfileForm = profileForm || {
    phone: currentProfile?.phone || '',
    email: currentProfile?.email || '',
    bloodGroup: currentProfile?.bloodGroup || 'UNKNOWN',
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Patient Self-Service Portal</h1>
          <p className="text-sm text-slate-500 mt-1">
            Securely access your appointments, clinical records, prescriptions, approved lab
            reports, and billing statements.
          </p>
        </div>
        <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
          <ShieldCheck className="h-4 w-4 mr-1.5" /> Strict Patient Ownership Enforced
        </span>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-4 rounded-lg border text-sm flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 bg-white p-2 rounded-xl border border-slate-200 shadow-sm">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id);
                setFeedback(null);
              }}
              className={`inline-flex items-center px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                active
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5 mr-1.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Overview Tab */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {dashboardQuery.isLoading ? (
            <LoadingState label="Loading patient dashboard..." />
          ) : dashboardQuery.isError ? (
            <ErrorState message={(dashboardQuery.error as Error).message} />
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <SummaryCard
                  label="Upcoming Appointments"
                  value={dashboardQuery.data?.summary?.upcomingAppointmentCount ?? 0}
                  accent="teal"
                />
                <SummaryCard
                  label="Active Prescriptions"
                  value={dashboardQuery.data?.summary?.activePrescriptionCount ?? 0}
                  accent="indigo"
                />
                <SummaryCard
                  label="Approved Lab Reports"
                  value={dashboardQuery.data?.summary?.approvedLabReportCount ?? 0}
                  accent="emerald"
                />
                <SummaryCard
                  label="Outstanding Balance"
                  value={`$${(dashboardQuery.data?.summary?.outstandingBalance ?? 0).toFixed(2)}`}
                  accent="amber"
                />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm">
                  <h2 className="text-sm font-semibold text-slate-900 mb-3">
                    Upcoming Appointments
                  </h2>
                  {dashboardQuery.data?.upcomingAppointments?.length ? (
                    <ul className="space-y-2 text-sm">
                      {dashboardQuery.data.upcomingAppointments.map((appt: any) => (
                        <li
                          key={appt._id}
                          className="p-3 rounded-lg bg-slate-50 border border-slate-100 flex justify-between items-center"
                        >
                          <span className="font-medium text-slate-700">
                            {new Date(appt.startTime).toLocaleString()}
                          </span>
                          <StatusBadge status={appt.status} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState text="No upcoming appointments scheduled." />
                  )}
                </div>

                <div className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm">
                  <h2 className="text-sm font-semibold text-slate-900 mb-3">
                    Latest Approved Lab Reports
                  </h2>
                  {dashboardQuery.data?.latestLabReports?.length ? (
                    <ul className="space-y-2 text-sm">
                      {dashboardQuery.data.latestLabReports.map((rep: any) => (
                        <li
                          key={rep._id}
                          className="p-3 rounded-lg bg-slate-50 border border-slate-100 flex justify-between items-center"
                        >
                          <span className="font-medium text-slate-700">
                            Report #{String(rep._id).slice(-6)}
                          </span>
                          <StatusBadge status={rep.status} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState text="No approved lab reports available yet." />
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Appointments Tab */}
      {activeTab === 'appointments' && (
        <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900 mb-4">My Appointments</h2>
          {appointmentsQuery.isLoading ? (
            <LoadingState label="Loading appointments..." />
          ) : appointmentsQuery.isError ? (
            <ErrorState message={(appointmentsQuery.error as Error).message} />
          ) : appointmentsQuery.data?.items?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Date & Time</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {appointmentsQuery.data.items.map((appt: any) => (
                    <tr key={appt._id}>
                      <td className="px-4 py-3 font-medium">
                        {new Date(appt.startTime).toLocaleString()}
                      </td>
                      <td className="px-4 py-3">{appt.type || 'REGULAR'}</td>
                      <td className="px-4 py-3">
                        <StatusBadge status={appt.status} />
                      </td>
                      <td className="px-4 py-3 text-slate-500">{appt.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState text="You have no recorded appointments." />
          )}
        </div>
      )}

      {/* Medical Records Tab */}
      {activeTab === 'records' && (
        <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm space-y-6">
          <h2 className="text-lg font-semibold text-slate-900">Medical History & Records</h2>
          {recordsQuery.isLoading ? (
            <LoadingState label="Loading medical records..." />
          ) : recordsQuery.isError ? (
            <ErrorState message={(recordsQuery.error as Error).message} />
          ) : (
            <>
              <div>
                <h3 className="text-sm font-semibold text-slate-700 mb-2">Clinical Encounters</h3>
                {recordsQuery.data?.encounters?.length ? (
                  <div className="space-y-3">
                    {recordsQuery.data.encounters.map((enc: any) => (
                      <div
                        key={enc._id}
                        className="p-4 rounded-lg border border-slate-200 bg-slate-50"
                      >
                        <div className="flex justify-between items-center">
                          <span className="font-medium text-slate-900">
                            {enc.chiefComplaint || 'Clinical Visit'}
                          </span>
                          <StatusBadge status={enc.status || 'RECORDED'} />
                        </div>
                        <p className="text-xs text-slate-500 mt-1">
                          {enc.createdAt ? new Date(enc.createdAt).toLocaleDateString() : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState text="No clinical encounters recorded yet." />
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-lg border border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-700 mb-2">Allergies</h3>
                  {recordsQuery.data?.allergies?.length ? (
                    <ul className="space-y-1 text-sm text-slate-600">
                      {recordsQuery.data.allergies.map((a: any) => (
                        <li key={a._id}>
                          <span className="font-medium text-slate-800">{a.allergen}</span> —{' '}
                          {a.severity}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState text="No known allergies recorded." />
                  )}
                </div>

                <div className="p-4 rounded-lg border border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-700 mb-2">Vaccinations</h3>
                  {recordsQuery.data?.vaccinations?.length ? (
                    <ul className="space-y-1 text-sm text-slate-600">
                      {recordsQuery.data.vaccinations.map((v: any) => (
                        <li key={v._id}>
                          <span className="font-medium text-slate-800">{v.vaccineName}</span> —{' '}
                          {new Date(v.administeredDate).toLocaleDateString()}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState text="No vaccination records available." />
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Prescriptions Tab */}
      {activeTab === 'prescriptions' && (
        <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900 mb-4">My Prescriptions</h2>
          {prescriptionsQuery.isLoading ? (
            <LoadingState label="Loading prescriptions..." />
          ) : prescriptionsQuery.isError ? (
            <ErrorState message={(prescriptionsQuery.error as Error).message} />
          ) : prescriptionsQuery.data?.items?.length ? (
            <div className="space-y-4">
              {prescriptionsQuery.data.items.map((rx: any) => (
                <div
                  key={rx._id}
                  className="p-4 rounded-lg border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {rx.diagnosis || `Prescription #${String(rx._id).slice(-6)}`}
                      </span>
                      <StatusBadge status={rx.status} />
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {rx.items?.length || 0} medication(s) • Issued{' '}
                      {new Date(rx.issuedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <button
                    onClick={() => handleDownloadPdf(rx._id)}
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border border-teal-600 text-teal-700 text-xs font-medium hover:bg-teal-50"
                  >
                    <Download className="h-3.5 w-3.5 mr-1.5" /> Download PDF
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="No prescriptions issued yet." />
          )}
        </div>
      )}

      {/* Lab Reports Tab */}
      {activeTab === 'labs' && (
        <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900">Approved Laboratory Reports</h2>
            <span className="inline-flex items-center text-xs text-slate-500">
              <Clock className="h-3.5 w-3.5 mr-1" /> Unapproved results remain hidden pending
              clinical review
            </span>
          </div>
          {labsQuery.isLoading ? (
            <LoadingState label="Loading approved lab reports..." />
          ) : labsQuery.isError ? (
            <ErrorState message={(labsQuery.error as Error).message} />
          ) : labsQuery.data?.items?.length ? (
            <div className="space-y-3">
              {labsQuery.data.items.map((rep: any) => (
                <div key={rep._id} className="p-4 rounded-lg border border-slate-200">
                  <div className="flex justify-between items-center">
                    <span className="font-semibold text-slate-900">
                      Lab Report #{String(rep._id).slice(-6)}
                    </span>
                    <StatusBadge status={rep.status} />
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    {rep.results?.length || 0} parameter(s) • Approved{' '}
                    {rep.reviewedAt ? new Date(rep.reviewedAt).toLocaleDateString() : '—'}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="No approved laboratory reports are available." />
          )}
        </div>
      )}

      {/* Billing & Payments Tab */}
      {activeTab === 'billing' && (
        <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900 mb-4">Invoices & Payments</h2>
          {invoicesQuery.isLoading ? (
            <LoadingState label="Loading invoices..." />
          ) : invoicesQuery.isError ? (
            <ErrorState message={(invoicesQuery.error as Error).message} />
          ) : invoicesQuery.data?.items?.length ? (
            <div className="space-y-3">
              {invoicesQuery.data.items.map((inv: any) => (
                <div
                  key={inv._id}
                  className="p-4 rounded-lg border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">{inv.invoiceNumber}</span>
                      <StatusBadge status={inv.status} />
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Total: ${Number(inv.totalAmount).toFixed(2)} • Balance Due: $
                      {Number(inv.balanceDue).toFixed(2)}
                    </p>
                  </div>
                  {inv.balanceDue > 0 && inv.status !== 'CANCELLED' && inv.status !== 'VOID' && (
                    <div className="flex items-center gap-2">
                      <button
                        disabled={initiatePaymentMutation.isPending}
                        onClick={() =>
                          initiatePaymentMutation.mutate({
                            invoiceId: inv._id,
                            amount: inv.balanceDue,
                            paymentMethod: 'STRIPE',
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-medium hover:bg-teal-700 disabled:opacity-50"
                      >
                        Pay via Stripe
                      </button>
                      <button
                        disabled={initiatePaymentMutation.isPending}
                        onClick={() =>
                          initiatePaymentMutation.mutate({
                            invoiceId: inv._id,
                            amount: inv.balanceDue,
                            paymentMethod: 'RAZORPAY',
                          })
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"
                      >
                        Pay via Razorpay
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text="No invoices found for your account." />
          )}
        </div>
      )}

      {/* Profile Tab */}
      {activeTab === 'profile' && (
        <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm max-w-xl">
          <h2 className="text-lg font-semibold text-slate-900 mb-4">My Profile</h2>
          {profileQuery.isLoading ? (
            <LoadingState label="Loading profile..." />
          ) : profileQuery.isError ? (
            <ErrorState message={(profileQuery.error as Error).message} />
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                updateProfileMutation.mutate(effectiveProfileForm);
              }}
            >
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Phone</label>
                <input
                  type="text"
                  value={effectiveProfileForm.phone}
                  onChange={(e) =>
                    setProfileForm({ ...effectiveProfileForm, phone: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Email</label>
                <input
                  type="email"
                  value={effectiveProfileForm.email}
                  onChange={(e) =>
                    setProfileForm({ ...effectiveProfileForm, email: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Blood Group</label>
                <select
                  value={effectiveProfileForm.bloodGroup}
                  onChange={(e) =>
                    setProfileForm({ ...effectiveProfileForm, bloodGroup: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'UNKNOWN'].map((bg) => (
                    <option key={bg} value={bg}>
                      {bg}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                disabled={updateProfileMutation.isPending}
                className="px-4 py-2 rounded-lg bg-teal-600 text-white text-sm font-medium hover:bg-teal-700 disabled:opacity-50"
              >
                {updateProfileMutation.isPending ? 'Saving...' : 'Save Changes'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

const SummaryCard: React.FC<{
  label: string;
  value: string | number;
  accent: 'teal' | 'indigo' | 'emerald' | 'amber';
}> = ({ label, value, accent }) => {
  const accentMap = {
    teal: 'text-teal-700 bg-teal-50 border-teal-200',
    indigo: 'text-indigo-700 bg-indigo-50 border-indigo-200',
    emerald: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    amber: 'text-amber-700 bg-amber-50 border-amber-200',
  };
  return (
    <div className={`rounded-xl p-5 border ${accentMap[accent]}`}>
      <div className="text-xs font-semibold uppercase tracking-wider opacity-80">{label}</div>
      <div className="text-2xl font-bold mt-2">{value}</div>
    </div>
  );
};

const StatusBadge: React.FC<{ status: string }> = ({ status }) => (
  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
    {status}
  </span>
);

const LoadingState: React.FC<{ label: string }> = ({ label }) => (
  <div className="flex items-center justify-center py-8 text-sm text-slate-500 gap-2">
    <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
    {label}
  </div>
);

const EmptyState: React.FC<{ text: string }> = ({ text }) => (
  <p className="text-sm text-slate-500 py-4">{text}</p>
);

const ErrorState: React.FC<{ message: string }> = ({ message }) => (
  <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-sm flex items-center gap-2">
    <AlertCircle className="h-4 w-4 shrink-0" />
    {message}
  </div>
);
